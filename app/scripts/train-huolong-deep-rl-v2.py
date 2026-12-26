"""Stage125: shared-state vectorized CRN advantage/ranking + real Monte Carlo."""
import sys
sys.dont_write_bytecode = True
import argparse
import importlib.util
import json
import math
import os
from pathlib import Path
import time
import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

SPEC = importlib.util.spec_from_file_location('stage124_net', Path(__file__).with_name('train-huolong-deep-rl.py'))
BASE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BASE)
DATA = Path('E:/huolong-ml-data/stage125').resolve()
ROOT = Path(__file__).resolve().parents[2]


class Net(BASE.DeepDMCNet):
    def __init__(self):
        super().__init__()
        self.drop = nn.Dropout(0.05)

    def forward(self, states, actions=None):
        flat = actions is None
        if flat:
            actions = states[:, None, 224:320]
            states = states[:, :224]
        b, k, _ = actions.shape
        s = self.drop(self.state(states))[:, None, :]
        a = self.drop(F.leaky_relu(self.layer(6, actions.reshape(b*k, 96)), 0.05)).reshape(b, k, 128)
        fused = torch.cat((s+a, s*a), dim=2).reshape(b*k, 256)
        h = self.drop(F.leaky_relu(self.layer(7, fused), 0.05))
        q = self.layers[8](h).reshape(b, k)
        return q[:, 0] if flat else q


class Dataset:
    def __init__(self, directories):
        self.maps, self.offsets, self.manifests = [], [0], []
        for directory in directories:
            p = Path(directory).resolve()
            if DATA not in p.parents:
                raise ValueError('Dataset must be external')
            m = json.loads((p/'manifest.json').read_text(encoding='utf-8'))
            if m['width'] != 1403 or m['analyticWeight'] != 0 or len(set(m['reservedSeeds'])) < 40:
                raise ValueError('Wrong schema/teacher/guard')
            if set(m['seeds']).intersection(m['blockedSeeds']):
                raise ValueError('Seed leak')
            total = 0
            for shard in m['shards']:
                f = p/('shard_%s.f32' % shard['id'])
                if f.stat().st_size != shard['samples']*5612:
                    raise ValueError('Incomplete shard')
                if shard['samples']:
                    a = np.memmap(f, mode='r', dtype='<f4', shape=(shard['samples'], 1403))
                    self.maps.append(a)
                    self.offsets.append(self.offsets[-1]+len(a))
                    total += len(a)
            if total != m['samples']:
                raise ValueError('Sample count mismatch')
            self.manifests.append(m)
        self.n = self.offsets[-1]

    def batch(self, ids):
        a = np.empty((len(ids), 1403), dtype=np.float32)
        which = np.searchsorted(self.offsets[1:], ids, side='right')
        for k in np.unique(which):
            select = which == k
            a[select] = self.maps[k][ids[select]-self.offsets[k]]
        mask = a[:, 1388:1400]
        played = a[:, 1400].astype(np.int64)
        if (not np.isfinite(a).all() or not np.isin(mask, [0, 1]).all() or
                (mask.sum(1) < 2).any() or (played < 0).any() or (played >= 12).any() or
                (mask[np.arange(len(a)), played] != 1).any() or
                (np.abs((a[:, 1376:1388]*mask).sum(1)) > 1e-5).any()):
            raise ValueError('Malformed training record')
        return a


def tensors(a, device):
    def t(x):
        return torch.from_numpy(np.ascontiguousarray(x)).to(device)
    return (t(a[:, :224]), t(a[:, 224:1376].reshape(-1, 12, 96)), t(a[:, 1376:1388]),
            t(a[:, 1388:1400]), t(a[:, 1400]).long(), t(a[:, 1401]), t(a[:, 1402]))


def loss_fn(q, adv, mask, idx, mc, lead):
    count = mask.sum(1, keepdim=True).clamp(min=1.0)
    mean = (q*mask).sum(1, keepdim=True)/count
    qa = (q-mean)*5.0*mask
    w = torch.where(lead > 0.5, 1.25, 1.0)
    la = (w*(F.smooth_l1_loss(qa, adv, beta=0.5, reduction='none')*mask).sum(1)/count.squeeze(1)).mean()
    target = F.softmax((adv/0.20).masked_fill(mask < 0.5, -1e9), dim=1)
    pred = F.log_softmax((qa/0.20).masked_fill(mask < 0.5, -1e9), dim=1)
    lr = (w*(-(target*pred*mask).sum(1))).mean()
    selected = q.gather(1, idx.unsqueeze(1)).squeeze(1)
    lm = F.smooth_l1_loss(selected, mc, beta=0.35)
    return la+0.40*lr+0.50*lm


@torch.no_grad()
def evaluate(net, ds, device):
    net.eval()
    hit = lead_hit = follow_hit = leads = follows = corr_n = 0
    corr_sum = sq = zero = pairs = 0.0
    ys, ps, all_q = [], [], []
    for st in range(0, ds.n, 256):
        a = ds.batch(np.arange(st, min(ds.n, st+256)))
        s, act, _, _, _, _, _ = tensors(a, device)
        q = net(s, act).cpu().numpy().astype(np.float64)
        mask, adv = a[:, 1388:1400].astype(bool), a[:, 1376:1388].astype(np.float64)
        count = mask.sum(1, keepdims=True)
        qa = (q-(q*mask).sum(1, keepdims=True)/count)*5
        pbest = np.where(mask, q, -np.inf).argmax(1)
        tbest = np.where(mask, adv, -np.inf).argmax(1)
        good = pbest == tbest
        lead = a[:, 1402] > 0.5
        hit += int(good.sum())
        lead_hit += int((good & lead).sum())
        follow_hit += int((good & ~lead).sum())
        leads += int(lead.sum())
        follows += int((~lead).sum())
        target = (adv-(adv*mask).sum(1, keepdims=True)/count)*mask
        centered = qa*mask
        denom = np.sqrt((centered**2).sum(1)*(target**2).sum(1))
        valid = denom > 1e-12
        corr_sum += float(((centered*target).sum(1)[valid]/denom[valid]).sum())
        corr_n += int(valid.sum())
        sq += float((((qa-adv)*mask)**2).sum())
        zero += float((adv**2).sum())
        pairs += int(mask.sum())
        idx = a[:, 1400].astype(np.int64)
        ps.append(q[np.arange(len(a)), idx])
        ys.append(a[:, 1401].astype(np.float64))
        all_q.append(q[np.arange(len(a)), idx])
    p, y = np.concatenate(ps), np.concatenate(ys)
    mse = np.mean((p-y)**2)
    order = np.argsort(p, kind='stable')
    quart = max(1, len(p)//4)
    m = dict(valTop1Acc=hit/ds.n, valLeadTop1Acc=lead_hit/max(1, leads),
             valFollowTop1Acc=follow_hit/max(1, follows), valWithinStateCorr=corr_sum/max(1, corr_n),
             valAdvRmsePts=math.sqrt(sq/pairs)*20, valZeroAdvRmsePts=math.sqrt(zero/pairs)*20,
             valMcRmsePts=float(np.sqrt(mse)*100), valMcR2=float(1-mse/max(1e-12, np.var(y))),
             q4MinusQ1=float((y[order[-quart:]].mean()-y[order[:quart]].mean())*100))
    m['compositeScore'] = m['valWithinStateCorr']+0.5*m['valTop1Acc']-0.005*m['valMcRmsePts']
    return m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dirs', nargs='+', required=True)
    ap.add_argument('--val-dir', required=True)
    ap.add_argument('--epochs', type=int, required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--init')
    args = ap.parse_args()
    out = Path(args.out).resolve()
    allowed = ROOT/'app/games/huolong/ai/nn-deep-v1.bin'
    if out != allowed and DATA not in out.parents:
        raise ValueError('Output outside authorized scope')
    if out != allowed and out.exists():
        raise ValueError('Checkpoint exists')
    import torch_directml
    torch.set_num_threads(14)
    torch.set_num_interop_threads(2)
    names = [torch_directml.device_name(i).rstrip('\x00') for i in range(torch_directml.device_count())]
    index = next(i for i, name in enumerate(names) if '7900' in name)
    device = torch_directml.device(index)
    torch.manual_seed(20260530)
    random = np.random.default_rng(20260530)
    train, val = Dataset(args.data_dirs), Dataset([args.val_dir])
    train_seeds = [s for m in train.manifests for s in m['seeds']]
    val_seeds = [s for m in val.manifests for s in m['seeds']]
    if val_seeds != [20260399] or set(train_seeds).intersection(val_seeds):
        raise ValueError('Validation seed isolation')
    net = Net()
    if args.init:
        p = Path(args.init).resolve()
        if DATA not in p.parents:
            raise ValueError('Init outside task data')
        net.load_state_dict(torch.load(p, map_location='cpu', weights_only=True))
    net.to(device)
    opt = torch.optim.AdamW(net.parameters(), lr=1.5e-3, weight_decay=3e-4, foreach=False)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    start = time.monotonic()
    history, best, score = [], None, -float('inf')
    print(json.dumps(dict(event='start', samples=train.n, validation=val.n, device=names[index], backend='DirectML',
                         parameters=sum(p.numel() for p in net.parameters()))), flush=True)
    for ep in range(1, args.epochs+1):
        t = time.monotonic()
        net.train()
        order = random.permutation(train.n)
        total = 0.0
        for st in range(0, train.n, 256):
            a = train.batch(order[st:st+256])
            s, act, adv, mask, idx, mc, lead = tensors(a, device)
            opt.zero_grad(set_to_none=True)
            loss = loss_fn(net(s, act), adv, mask, idx, mc, lead)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2.0, foreach=False)
            opt.step()
            lv = float(loss.detach().cpu())
            if not math.isfinite(lv):
                raise ValueError('Nonfinite loss')
            total += lv*len(a)
        sched.step()
        metrics = evaluate(net, val, device)
        record = dict(epoch=ep, loss=total/train.n, seconds=time.monotonic()-t, **metrics)
        history.append(record)
        print(json.dumps(record), flush=True)
        if metrics['compositeScore'] > score:
            score = metrics['compositeScore']
            best = {k: v.detach().cpu().clone() for k, v in net.state_dict().items()}
    net = Net()
    net.load_state_dict(best)
    net.eval()
    metrics = evaluate(net, val, torch.device('cpu'))
    chosen = max(history, key=lambda r: r['compositeScore'])
    blob = BASE.export_model(net, out)
    r1 = sum(m['samples'] for m in train.manifests if m['mode'] == 'v2')
    r2 = sum(m['samples'] for m in train.manifests if m['mode'] == 'hybrid')
    meta = dict(modelVersion='deep-v2', version=1, architecture='DeepDMCNet-224-256-res2-128-bilinear-128-1',
                parameters=sum(p.numel() for p in net.parameters()), backend='DirectML', trainingBackend='DirectML',
                device=names[index], torch=torch.__version__, trainSeeds=train_seeds, valSeeds=val_seeds,
                r1Samples=r1, r2Samples=r2, gen0Samples=r1, gen1Samples=r2, valSamples=val.n,
                epochs=args.epochs, bestEpoch=chosen['epoch'], trainSeconds=time.monotonic()-start,
                dropout=0.05, analyticWeight=0, crnWorlds=32, crnTricks=14,
                paritySamples=BASE.parity_inputs(net), binSha256=blob['binarySha256'], **blob, **metrics)
    meta.update(valRmsePts=metrics['valMcRmsePts'], valR2=metrics['valMcR2'])
    meta['offlineTargetsMet'] = (metrics['valMcR2'] >= 0.88 and metrics['valWithinStateCorr'] >= 0.65 and
                                 metrics['valFollowTop1Acc'] >= 0.70 and metrics['valLeadTop1Acc'] >= 0.38)
    text = json.dumps(meta, separators=(',', ':'), allow_nan=False)+'\n'
    if len(text.encode()) > 8192:
        raise ValueError('Metadata >8192B')
    with out.with_suffix('.meta.json').open('w', encoding='utf-8', newline='\n') as f:
        f.write(text)
    torch.save(net.state_dict(), DATA/(out.stem+'.pt'))
    (DATA/(out.stem+'-history.json')).write_text(json.dumps(history), encoding='utf-8')
    print(json.dumps(dict(event='done', out=str(out), **metrics, offlineTargetsMet=meta['offlineTargetsMet'])), flush=True)


if __name__ == '__main__':
    main()
