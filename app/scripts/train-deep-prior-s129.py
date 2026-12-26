"""Stage 132: memory-mapped full-39 distillation on RX 7900 GRE."""
import sys
sys.dont_write_bytecode = True

import argparse
import importlib.util
import json
import math
import subprocess
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

SPEC = importlib.util.spec_from_file_location('stage124_net', Path(__file__).with_name('train-huolong-deep-rl.py'))
BASE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BASE)

DATA_ROOT = Path('E:/huolong-ml-data').resolve()
ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / 'app/games/huolong/ai/nn-prior-s129.bin'


class PriorS129Net(BASE.DeepDMCNet):
    def __init__(self):
        super().__init__()
        self.drop = nn.Dropout(0.06)

    def forward(self, states, actions=None):
        flat = actions is None
        if flat:
            actions = states[:, None, 224:320]
            states = states[:, :224]
        b, k, _ = actions.shape
        s = self.drop(self.state(states))[:, None, :]
        a = self.drop(F.leaky_relu(self.layer(6, actions.reshape(b * k, 96)), 0.05)).reshape(b, k, 128)
        fused = torch.cat((s + a, s * a), dim=2).reshape(b * k, 256)
        h = self.drop(F.leaky_relu(self.layer(7, fused), 0.05))
        q = self.layers[8](h).reshape(b, k)
        return q[:, 0] if flat else q


class Dataset:
    def __init__(self, directories):
        self.maps, self.offsets, seeds = [], [0], []
        for directory in directories:
            p = Path(directory).resolve()
            allowed = [DATA_ROOT / s for s in ('stage131/train', 'stage131/val', 'stage132/train_ext')]
            if p not in allowed:
                raise ValueError(f'Unauthorized dataset: {p}')
            m = json.loads((p / 'manifest.json').read_text(encoding='utf-8'))
            if (m['width'] != 1403 or m['analyticWeight'] != 0 or m['worlds'] != 32 or
                    len(set(m['reservedSeeds'])) < 64 or
                    m['rolloutPolicy'] != 'uniform random legal moves full-39 1x bottom'):
                raise ValueError('Invalid manifest schema/teacher/seed guard')
            expected = ([20260999] if p.name == 'val' else
                        list(range(20261001, 20261029)) if p.name == 'train_ext' else list(range(20260901, 20260929)))
            if m['seeds'] != expected or set(m['seeds']).intersection(m['blockedSeeds'] + seeds):
                raise ValueError('Seed leak or wrong dataset seeds')
            seeds.extend(m['seeds'])
            total = 0
            for shard in m['shards']:
                f = p / f"shard_{shard['id']}.f32"
                if f.stat().st_size != shard['samples'] * 5612:
                    raise ValueError(f'Incomplete shard: {f}')
                if shard['samples'] > 0:
                    mm = np.memmap(f, mode='r', dtype='<f4', shape=(shard['samples'], 1403))
                    self.maps.append(mm)
                    self.offsets.append(self.offsets[-1] + len(mm))
                    total += len(mm)
            if total != m['samples']:
                raise ValueError('Sample count mismatch')
        self.seeds = seeds
        self.n = self.offsets[-1]

    def batch(self, ids):
        a = np.empty((len(ids), 1403), dtype=np.float32)
        which = np.searchsorted(self.offsets[1:], ids, side='right')
        for k in np.unique(which):
            sel = which == k
            a[sel] = self.maps[k][ids[sel] - self.offsets[k]]
        if not np.isfinite(a).all():
            raise ValueError('Non-finite record')
        return a


def to_tensors(a, device):
    def t(x):
        return torch.from_numpy(np.ascontiguousarray(x)).to(device)
    return (
        t(a[:, :224]),
        t(a[:, 224:1376].reshape(-1, 12, 96)),
        t(a[:, 1376:1388]),
        t(a[:, 1388:1400]),
        t(a[:, 1400]).long(),
        t(a[:, 1401]),
        t(a[:, 1402])
    )


def loss_fn(q, adv, mask, idx, mc, lead):
    count = mask.sum(1, keepdim=True).clamp(min=1.0)
    mean = (q * mask).sum(1, keepdim=True) / count
    qa = (q - mean) * 5.0 * mask
    w = torch.where(lead > 0.5, 1.30, 1.0)
    la = (w * (F.smooth_l1_loss(qa, adv, beta=0.5, reduction='none') * mask).sum(1) / count.squeeze(1)).mean()
    target = F.softmax((adv / 0.25).masked_fill(mask < 0.5, -1e9), dim=1)
    pred = F.log_softmax((qa / 0.25).masked_fill(mask < 0.5, -1e9), dim=1)
    lr = (w * (-(target * pred * mask).sum(1))).mean()
    selected = q.gather(1, idx.unsqueeze(1)).squeeze(1)
    lm = F.smooth_l1_loss(selected, mc, beta=0.35)
    return la + 0.45 * lr + 0.40 * lm


@torch.no_grad()
def evaluate(net, ds, device):
    net.eval()
    hit = lead_hit = follow_hit = leads = follows = 0
    corr_sum = lead_corr_sum = follow_corr_sum = 0.0
    corr_n = lead_corr_n = follow_corr_n = 0
    reg_sum = lead_reg_sum = follow_reg_sum = 0.0
    rand_reg_sum = 0.0
    ps, ys = [], []
    for st in range(0, ds.n, 256):
        a = ds.batch(np.arange(st, min(ds.n, st + 256)))
        s, act, _, _, _, _, _ = to_tensors(a, device)
        q = net(s, act).cpu().numpy().astype(np.float64)
        mask = a[:, 1388:1400].astype(bool)
        adv = a[:, 1376:1388].astype(np.float64)
        lead = a[:, 1402] > 0.5
        count = mask.sum(1, keepdims=True)
        qa = (q - (q * mask).sum(1, keepdims=True) / count) * 5.0
        pbest = np.where(mask, q, -np.inf).argmax(1)
        tbest = np.where(mask, adv, -np.inf).argmax(1)
        good = pbest == tbest
        rows = np.arange(len(a))
        tmax = adv[rows, tbest]
        p_adv = adv[rows, pbest]
        reg = (tmax - p_adv) * 20.0
        mean_adv = (adv * mask).sum(1) / count.squeeze(1)
        rand_reg = (tmax - mean_adv) * 20.0

        hit += int(good.sum())
        lead_hit += int((good & lead).sum())
        follow_hit += int((good & ~lead).sum())
        leads += int(lead.sum())
        follows += int((~lead).sum())
        reg_sum += float(reg.sum())
        lead_reg_sum += float(reg[lead].sum())
        follow_reg_sum += float(reg[~lead].sum())
        rand_reg_sum += float(rand_reg.sum())

        target = (adv - (adv * mask).sum(1, keepdims=True) / count) * mask
        centered = qa * mask
        denom = np.sqrt((centered ** 2).sum(1) * (target ** 2).sum(1))
        valid = denom > 1e-12
        corrs = np.zeros(len(a), dtype=np.float64)
        corrs[valid] = (centered * target).sum(1)[valid] / denom[valid]
        corr_sum += float(corrs[valid].sum())
        corr_n += int(valid.sum())
        lv = valid & lead
        fv = valid & ~lead
        lead_corr_sum += float(corrs[lv].sum())
        lead_corr_n += int(lv.sum())
        follow_corr_sum += float(corrs[fv].sum())
        follow_corr_n += int(fv.sum())

        idx = a[:, 1400].astype(np.int64)
        ps.append(q[rows, idx])
        ys.append(a[:, 1401].astype(np.float64))

    p, y = np.concatenate(ps), np.concatenate(ys)
    mse = float(np.mean((p - y) ** 2))
    m = dict(
        valTop1Acc=hit / max(1, ds.n),
        valLeadTop1Acc=lead_hit / max(1, leads),
        valFollowTop1Acc=follow_hit / max(1, follows),
        valWithinStateCorr=corr_sum / max(1, corr_n),
        valLeadWithinStateCorr=lead_corr_sum / max(1, lead_corr_n),
        valFollowWithinStateCorr=follow_corr_sum / max(1, follow_corr_n),
        valRegretPts=reg_sum / max(1, ds.n),
        valLeadRegretPts=lead_reg_sum / max(1, leads),
        valFollowRegretPts=follow_reg_sum / max(1, follows),
        randomRegretPts=rand_reg_sum / max(1, ds.n),
        valMcRmsePts=math.sqrt(mse) * 100.0,
        valMcR2=float(1.0 - mse / max(1e-12, float(np.var(y))))
    )
    m['compositeScore'] = m['valWithinStateCorr'] - 0.12 * m['valRegretPts'] - 0.003 * m['valMcRmsePts']
    return m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dirs', required=True)
    ap.add_argument('--val-dir', required=True)
    ap.add_argument('--epochs', type=int, default=48)
    ap.add_argument('--batch-size', type=int, default=512)
    ap.add_argument('--out', default=str(DEFAULT_OUT))
    args = ap.parse_args()
    if args.epochs != 48 or args.batch_size != 512:
        raise ValueError('Stage 132 requires 48 epochs and batch_states=512')

    out = Path(args.out).resolve()
    if out != DEFAULT_OUT.resolve():
        raise ValueError(f'Unauthorized output path: {out}')

    import torch_directml
    torch.set_num_threads(14)
    torch.set_num_interop_threads(2)
    names = [torch_directml.device_name(i).rstrip('\x00') for i in range(torch_directml.device_count())]
    dml_idx = next(i for i, name in enumerate(names) if '7900' in name)
    device = torch_directml.device(dml_idx)

    torch.manual_seed(20260900)
    np_rng = np.random.default_rng(20260900)
    train_ds = Dataset(args.data_dirs.split(','))
    val_ds = Dataset([args.val_dir])
    train_seeds, val_seeds = train_ds.seeds, val_ds.seeds
    reserved = json.loads(subprocess.check_output(['node', '-e',
        "console.log(JSON.stringify(require('./app/scripts/tune-huolong-weights').ALL_RESERVED_HOLDOUT_SEEDS))"], cwd=ROOT))
    blocked = set(reserved + [20261224, 20261225, 20280101, 20280102, 20280103, 20280104] + list(range(20270309, 20270313)))
    all_seeds = train_seeds + val_seeds
    if (val_seeds != [20260999] or set(train_seeds) != set(range(20260901, 20260929)) | set(range(20261001, 20261029)) or
            len(all_seeds) != 57 or len(set(all_seeds)) != 57 or len(set(reserved)) < 68 or
            any(s in blocked or 20260101 <= s <= 20260814 for s in all_seeds)):
        raise ValueError('Full 57-seed isolation failed')

    net = PriorS129Net().to(device)
    params = sum(p.numel() for p in net.parameters())
    opt = torch.optim.AdamW(net.parameters(), lr=1.5e-3, weight_decay=3e-4, foreach=False)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=46, eta_min=2e-5)
    start = time.monotonic()
    best_score = -float('inf')
    best_epoch = 0
    best_state = None
    bs = args.batch_size

    print(json.dumps({
        'event': 'start', 'device': names[dml_idx], 'backend': 'DirectML',
        'parameters': params, 'trainSamples': train_ds.n, 'valSamples': val_ds.n,
        'epochs': args.epochs, 'batchSize': bs
    }), flush=True)

    for ep in range(1, args.epochs + 1):
        if ep <= 2:
            for group in opt.param_groups:
                group['lr'] = 3e-4 + (ep - 1) * 1.2e-3
        lr = opt.param_groups[0]['lr']
        t0 = time.monotonic()
        net.train()
        order = np_rng.permutation(train_ds.n)
        total_loss = 0.0
        for st in range(0, train_ds.n, bs):
            a = train_ds.batch(order[st:st + bs])
            s, act, adv, mask, idx, mc, lead = to_tensors(a, device)
            opt.zero_grad(set_to_none=True)
            loss = loss_fn(net(s, act), adv, mask, idx, mc, lead)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2.0, foreach=False)
            opt.step()
            lv = float(loss.detach().cpu())
            if not math.isfinite(lv):
                raise ValueError('Non-finite loss')
            total_loss += lv * len(a)
        if ep >= 3:
            sched.step()
        metrics = evaluate(net, val_ds, device)
        if metrics['compositeScore'] > best_score:
            best_score = metrics['compositeScore']
            best_epoch = ep
            best_state = {k: v.detach().cpu().clone() for k, v in net.state_dict().items()}
        print(json.dumps({
            'epoch': ep, 'lr': lr, 'loss': total_loss / train_ds.n, 'seconds': time.monotonic() - t0, **metrics
        }), flush=True)
        if ep >= 28 and ep - best_epoch >= 10:
            break

    cpu_net = PriorS129Net()
    cpu_net.load_state_dict(best_state)
    cpu_net.eval()
    final_metrics = evaluate(cpu_net, val_ds, torch.device('cpu'))
    blob = BASE.export_model(cpu_net, out)
    meta = dict(
        modelVersion='prior-s129-v2', version=2,
        architecture='DeepDMCNet-224-256-res2-128-bilinear-128-1',
        parameters=params, backend='DirectML', device=names[dml_idx],
        torch=torch.__version__, trainSeeds=train_seeds, valSeeds=val_seeds,
        trainSamples=train_ds.n, valSamples=val_ds.n,
        epochs=args.epochs, actualEpochs=ep, bestEpoch=best_epoch, trainSeconds=time.monotonic() - start,
        batchStates=bs, warmupEpochs=2, cosineEpochs=46, minLr=2e-5, earlyStopMinEpoch=28, patience=10,
        dropout=0.06, weightDecay=3e-4, analyticWeight=0, crnWorlds=32, fullGameDirect=True,
        paritySamples=BASE.parity_inputs(cpu_net), binSha256=blob['binarySha256'],
        **blob, **final_metrics
    )
    meta_text = json.dumps(meta, separators=(',', ':'), allow_nan=False) + '\n'
    if len(meta_text.encode('utf-8')) > 8192:
        raise ValueError(f'Metadata > 8192B: {len(meta_text.encode("utf-8"))}')
    out.with_suffix('.meta.json').write_text(meta_text, encoding='utf-8', newline='\n')
    print(json.dumps({'event': 'done', 'out': str(out), 'bestEpoch': best_epoch, **final_metrics}), flush=True)


if __name__ == '__main__':
    main()
