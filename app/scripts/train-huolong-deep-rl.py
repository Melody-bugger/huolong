"""Stage 124: true-return DeepDMCNet; shards and checkpoints stay outside the repo."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import sys
import time
import numpy as np
import torch
from torch import nn
import torch.nn.functional as F


SHAPES = [(256, 224), (256, 256), (256, 256), (256, 256), (256, 256),
          (128, 256), (128, 96), (128, 256), (1, 128)]
ROOT = Path(__file__).resolve().parents[2]
DATA_ROOT = Path('E:/huolong-ml-data/stage124').resolve()


class DeepDMCNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.ModuleList([nn.Linear(c, r) for r, c in SHAPES])
        self.norms = nn.ModuleList([nn.LayerNorm(r, eps=1e-5) for r, _ in SHAPES[:8]])

    def layer(self, i, x):
        return self.norms[i](self.layers[i](x))

    def state(self, s):
        h = F.leaky_relu(self.layer(0, s), 0.05)
        h = F.leaky_relu(h + self.layer(2, F.leaky_relu(self.layer(1, h), 0.05)), 0.05)
        h = F.leaky_relu(h + self.layer(4, F.leaky_relu(self.layer(3, h), 0.05)), 0.05)
        return F.leaky_relu(self.layer(5, h), 0.05)

    def forward(self, x):
        s = self.state(x[:, :224])
        a = F.leaky_relu(self.layer(6, x[:, 224:320]), 0.05)
        f = torch.cat((s + a, s * a), dim=1)
        return self.layers[8](F.leaky_relu(self.layer(7, f), 0.05)).squeeze(1)


def backend():
    torch.set_num_threads(14)
    torch.set_num_interop_threads(2)
    reason = ''
    try:
        import torch_directml
        names = [torch_directml.device_name(i).rstrip('\x00') for i in range(torch_directml.device_count())]
        idx = next(i for i, name in enumerate(names) if '7900' in name)
        d = torch_directml.device(idx)
        x = torch.ones((32, 32), device=d, requires_grad=True)
        (x @ x).sum().backward()
        assert float(x.grad.sum().cpu()) == 65536
        # Exercise the actual graph and optimizer, not only a matmul.
        m = DeepDMCNet().to(d)
        opt = torch.optim.AdamW(m.parameters(), lr=1.5e-3, weight_decay=1e-4, foreach=False)
        loss = F.smooth_l1_loss(m(torch.ones((8, 320), device=d)), torch.ones(8, device=d), beta=0.35)
        loss.backward()
        nn.utils.clip_grad_norm_(m.parameters(), 2.0, foreach=False)
        opt.step()
        if not math.isfinite(float(loss.detach().cpu())):
            raise RuntimeError('Nonfinite DirectML graph smoke')
        return d, 'DirectML', names[idx], reason
    except Exception as e:
        reason = repr(e)
    fallback = Path('F:/python/python.exe')
    if Path(sys.executable).resolve() != fallback.resolve():
        if not fallback.is_file():
            raise RuntimeError('CPU fallback interpreter missing: ' + str(fallback))
        os.environ['HL_DEEP_FALLBACK_REASON'] = reason
        os.execv(str(fallback), [str(fallback), str(Path(__file__).resolve()), *sys.argv[1:]])
    reason = os.environ.get('HL_DEEP_FALLBACK_REASON', reason)
    return torch.device('cpu'), 'CPU', os.environ.get('PROCESSOR_IDENTIFIER', 'AMD Ryzen 7 7800X3D'), reason


class Shards:
    def __init__(self, dirs):
        self.maps, self.starts, self.manifests = [], [0], []
        for directory in dirs:
            p = Path(directory).resolve()
            if DATA_ROOT not in p.parents:
                raise ValueError('Data must be outside repo under stage124')
            manifest = json.loads((p / 'manifest.json').read_text(encoding='utf-8'))
            if len(manifest['reservedSeeds']) < 36:
                raise ValueError('Incomplete seed registry')
            blocked = set(manifest['blockedSeeds'])
            if blocked.intersection(manifest['seeds']):
                raise ValueError('Forbidden seed leak')
            total = 0
            for shard in manifest['shards']:
                f = p / ('shard_%s.f32' % shard['workerId'])
                if f.stat().st_size != shard['samples'] * 321 * 4:
                    raise ValueError('Incomplete/misaligned shard')
                if not shard['samples']:
                    continue
                mm = np.memmap(f, dtype='<f4', mode='r', shape=(shard['samples'], 321))
                self.maps.append(mm)
                self.starts.append(self.starts[-1] + len(mm))
                total += len(mm)
            if total != manifest['samples']:
                raise ValueError('Manifest sample mismatch')
            self.manifests.append(manifest)
        self.n = self.starts[-1]
        if not self.n:
            raise ValueError('No samples')

    def batch(self, ids):
        # mmap opens without a full-data copy; only the selected minibatch is gathered.
        out = np.empty((len(ids), 321), dtype=np.float32)
        which = np.searchsorted(self.starts[1:], ids, side='right')
        for k in np.unique(which):
            mask = which == k
            out[mask] = self.maps[k][ids[mask] - self.starts[k]]
        if not np.isfinite(out).all():
            raise ValueError('Nonfinite data')
        return out


@torch.no_grad()
def evaluate(model, ds, device, bs=2048):
    model.eval()
    ys, qs = [], []
    for start in range(0, ds.n, bs):
        a = ds.batch(np.arange(start, min(ds.n, start + bs)))
        qs.append(model(torch.from_numpy(a[:, :320].copy()).to(device)).cpu().numpy())
        ys.append(a[:, 320].copy())
    y, q = np.concatenate(ys).astype(np.float64), np.concatenate(qs).astype(np.float64)
    mse = np.mean((q - y)**2)
    order = np.argsort(q, kind='stable')
    quart = max(1, len(q) // 4)
    return dict(valRmsePts=float(np.sqrt(mse) * 100),
                valR2=float(1 - mse / max(1e-12, np.var(y))),
                q4MinusQ1=float((np.mean(y[order[-quart:]]) - np.mean(y[order[:quart]])) * 100))


def export_model(model, output):
    blob = bytearray(b'HLDN' + struct.pack('<II', 1, 34))
    for i, (rows, cols) in enumerate(SHAPES):
        tensors = [model.layers[i].weight, model.layers[i].bias]
        if i < 8:
            tensors += [model.norms[i].weight, model.norms[i].bias]
        for j, t in enumerate(tensors):
            a = t.detach().cpu().numpy().astype('<f4')
            if j == 0:
                scale = np.float32(max(float(np.abs(a).max()) / 32767, 1e-12))
                data = np.clip(np.rint(a / scale), -32767, 32767).astype('<i2').tobytes()
                blob += struct.pack('<IIf', rows, cols, float(scale)) + data
            else:
                blob += struct.pack('<IIf', 1, rows, 0) + a.tobytes()
    if len(blob) > 1048576:
        raise ValueError('Binary exceeds 1MB')
    output.write_bytes(blob)
    return dict(binaryBytes=len(blob), binarySha256=hashlib.sha256(blob).hexdigest())


def parity_inputs(model):
    samples = []
    # Explicit, compact, deterministic float32 input vectors, including large power/100 fields.
    for k in range(5):
        x = np.zeros(320, dtype=np.float32)
        for j in range(320):
            if (j * 17 + k * 13) % 11 == 0:
                x[j] = ((j + 3 * k) % 5) * 0.25
        x[202], x[214], x[220], x[224 + 66], x[224 + 67] = (-1 if k & 1 else 1), 1, k * 25, 100, 0.12
        q = float(model(torch.from_numpy(x[None, :])).detach()[0])
        # Decimal strings below roundtrip to the exact float32; avoid 0.119999997 metadata bloat.
        vec = [int(v) if float(v).is_integer() else round(float(v), 2) for v in x]
        samples.append(dict(state=vec[:224], action=vec[224:], q=q))
    return samples


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dirs', nargs='+', required=True)
    ap.add_argument('--val-dir', required=True)
    ap.add_argument('--epochs', type=int, required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--init')
    args = ap.parse_args()
    start = time.monotonic()
    out = Path(args.out).resolve()
    allowed = ROOT / 'app/games/huolong/ai/nn-deep-v1.bin'
    if out != allowed and DATA_ROOT not in out.parents:
        raise ValueError('Checkpoint must be external or the exclusive final binary')
    if out.exists() or out.with_suffix('.meta.json').exists():
        raise ValueError('Refusing to overwrite existing exported files')
    if args.epochs < 1:
        raise ValueError('Invalid epoch count')
    train, val = Shards(args.data_dirs), Shards([args.val_dir])
    train_seeds = [s for m in train.manifests for s in m['seeds']]
    val_seeds = [s for m in val.manifests for s in m['seeds']]
    if val_seeds != [20260399] or set(train_seeds).intersection(val_seeds):
        raise ValueError('Training/validation seed overlap or invalid validation set')
    device, training_backend, name, reason = backend()
    torch.manual_seed(20260430)
    np_rng = np.random.default_rng(20260430)
    model = DeepDMCNet()
    if args.init:
        p = Path(args.init).resolve()
        if DATA_ROOT not in p.parents:
            raise ValueError('Init checkpoint must be outside repo')
        model.load_state_dict(torch.load(p, map_location='cpu', weights_only=True))
    model.to(device)
    params = sum(p.numel() for p in model.parameters())
    print(json.dumps(dict(event='train-start', trainingBackend=training_backend, device=name,
                         fallbackReason=reason, torch=torch.__version__, cpuCapability=torch.backends.cpu.get_cpu_capability(),
                         threads=torch.get_num_threads(), interopThreads=torch.get_num_interop_threads(),
                         parameters=params, samples=train.n, valSamples=val.n)), flush=True)
    opt = torch.optim.AdamW(model.parameters(), lr=1.5e-3, weight_decay=1e-4, foreach=False)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    loss_fn = nn.SmoothL1Loss(beta=0.35)
    best, best_mse, history = None, float('inf'), []
    for ep in range(1, args.epochs + 1):
        ep_t = time.monotonic()
        model.train()
        order = np_rng.permutation(train.n)
        total_loss = 0
        for st in range(0, train.n, 2048):
            a = train.batch(order[st:st + 2048])
            x = torch.from_numpy(a[:, :320].copy()).to(device)
            y = torch.from_numpy(a[:, 320].copy()).to(device)
            opt.zero_grad(set_to_none=True)
            loss = loss_fn(model(x), y)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 2.0, foreach=False)
            opt.step()
            lv = float(loss.detach().cpu())
            if not math.isfinite(lv):
                raise RuntimeError('Nonfinite loss; no export')
            total_loss += lv * len(a)
        sched.step()
        metrics = evaluate(model, val, device)
        record = dict(epoch=ep, loss=total_loss / train.n, seconds=time.monotonic() - ep_t, **metrics)
        history.append(record)
        print(json.dumps(dict(event='epoch', **record)), flush=True)
        if metrics['valRmsePts'] < best_mse:
            best_mse = metrics['valRmsePts']
            best = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    model = DeepDMCNet()
    model.load_state_dict(best)
    model.eval()
    metrics = evaluate(model, val, torch.device('cpu'))
    # Independent target, never a fabricated pass. Failing the R2 target is recorded for review.
    gen0 = sum(m['samples'] for m in train.manifests if m['mode'] == 'v2')
    gen1 = sum(m['samples'] for m in train.manifests if m['mode'] == 'deep')
    meta = dict(version=1, architecture='DeepDMCNet-224-256-res2-128-bilinear-128-1',
                parameters=params, trainingBackend=training_backend, device=name, fallbackReason=reason,
                cpuCapability=torch.backends.cpu.get_cpu_capability(), torch=torch.__version__,
                trainSeeds=train_seeds, valSeeds=val_seeds, gen0Samples=gen0, gen1Samples=gen1,
                valSamples=val.n, epochs=args.epochs, bestEpoch=min(history, key=lambda x: x['valRmsePts'])['epoch'],
                trainSeconds=time.monotonic()-start, **metrics, targetValR2=0.90,
                targetMet=metrics['valR2'] >= 0.90, label='signed(finalDefPts-curDefPts)/100; settlement 1x bottom',
                paritySamples=parity_inputs(model))
    # Check metadata size before writing either final artifact.
    provisional = json.dumps(meta, separators=(',', ':'), allow_nan=False)
    if len(provisional.encode()) + 150 > 8192:
        raise ValueError('Metadata exceeds 8KB')
    out.parent.mkdir(parents=True, exist_ok=True)
    meta.update(export_model(model, out))
    text = json.dumps(meta, separators=(',', ':'), allow_nan=False) + '\n'
    if len(text.encode()) > 8192:
        raise ValueError('Metadata exceeds 8KB')
    with out.with_suffix('.meta.json').open('w', encoding='utf-8', newline='\n') as f:
        f.write(text)
    # Checkpoint is always external, including final training.
    checkpoint = DATA_ROOT / (out.stem + '.pt')
    torch.save(model.state_dict(), checkpoint)
    (DATA_ROOT / (out.stem + '-history.json')).write_text(json.dumps(history), encoding='utf-8')
    print(json.dumps(dict(event='train-done', output=str(out), checkpoint=str(checkpoint),
                         **{k: meta[k] for k in ['trainingBackend', 'device', 'trainSeconds', 'gen0Samples', 'gen1Samples',
                                                'valRmsePts', 'valR2', 'q4MinusQ1', 'targetMet', 'binaryBytes']})), flush=True)


if __name__ == '__main__':
    main()
