"""Stage 127 Wave 1A: Train 112-dim zero-GC leaf value network V_leaf on RX 7900 GRE."""
import sys
sys.dont_write_bytecode = True

import argparse
import hashlib
import json
import math
import struct
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

DATA_ROOT = Path('E:/huolong-ml-data/stage127').resolve()
ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / 'app/games/huolong/ai/nn-leaf-v1.bin'
DIMS = (112, 96, 48, 1)


class LeafValueNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.fc0 = nn.Linear(112, 96)
        self.fc1 = nn.Linear(96, 48)
        self.fc2 = nn.Linear(48, 1)

    def forward(self, x):
        h = F.leaky_relu(self.fc0(x), 0.05)
        h = F.leaky_relu(self.fc1(h), 0.05)
        return self.fc2(h).squeeze(-1)


def load_dir(directory: Path):
    p = directory.resolve()
    if DATA_ROOT not in p.parents:
        raise ValueError(f'Dataset must be under {DATA_ROOT}: {p}')
    manifest = json.loads((p / 'manifest.json').read_text(encoding='utf-8'))
    if manifest['width'] != 113 or len(set(manifest['reservedSeeds'])) < 48:
        raise ValueError('Invalid manifest width or reserved seed guard')
    if set(manifest['seeds']).intersection(manifest['blockedSeeds']):
        raise ValueError('Seed leak detected in manifest')
    parts = []
    total = 0
    for shard in manifest['shards']:
        f = p / f"shard_{shard['id']}.f32"
        expected = shard['samples'] * 113 * 4
        if f.stat().st_size != expected:
            raise ValueError(f'Shard size mismatch: {f}')
        if shard['samples'] > 0:
            arr = np.fromfile(f, dtype='<f4').reshape(shard['samples'], 113)
            parts.append(arr)
            total += shard['samples']
    if total != manifest['samples']:
        raise ValueError('Sample count mismatch')
    data = np.concatenate(parts, axis=0)
    if not np.isfinite(data).all():
        raise ValueError('Non-finite values in dataset')
    return data, manifest


def calc_metrics(pred, target):
    err = pred - target
    mse = float(np.mean(err ** 2))
    rmse_pts = math.sqrt(mse) * 100.0
    mae_pts = float(np.mean(np.abs(err))) * 100.0
    var = float(np.var(target))
    r2 = float(1.0 - mse / max(1e-12, var))
    zero_rmse_pts = math.sqrt(float(np.mean(target ** 2))) * 100.0
    reduction = (zero_rmse_pts - rmse_pts) / max(1e-12, zero_rmse_pts)
    return dict(
        count=int(len(target)),
        rmsePts=rmse_pts,
        maePts=mae_pts,
        r2=r2,
        zeroRmsePts=zero_rmse_pts,
        rmseReduction=reduction
    )


@torch.no_grad()
def evaluate_split(net, x_np, y_np, device, batch_size=4096):
    net.eval()
    preds = np.empty(len(x_np), dtype=np.float64)
    for st in range(0, len(x_np), batch_size):
        xb = torch.from_numpy(x_np[st:st + batch_size]).to(device)
        preds[st:st + batch_size] = net(xb).detach().cpu().numpy()
    cards_left = x_np[:, 0] * 39.0
    mid_mask = cards_left > 16.5
    end_mask = ~mid_mask
    return dict(
        overall=calc_metrics(preds, y_np),
        mid=calc_metrics(preds[mid_mask], y_np[mid_mask]) if mid_mask.any() else None,
        end=calc_metrics(preds[end_mask], y_np[end_mask]) if end_mask.any() else None
    )


def export_hllv(net: LeafValueNet, out_path: Path):
    buf = bytearray()
    buf += b'HLLV'
    buf += struct.pack('<I', 1)
    buf += struct.pack('<4I', *DIMS)
    for layer in (net.fc0, net.fc1, net.fc2):
        w = layer.weight.detach().cpu().numpy().astype(np.float32)
        b = layer.bias.detach().cpu().numpy().astype(np.float32)
        max_abs = float(np.max(np.abs(w)))
        scale = max(max_abs / 32767.0, 1e-8)
        wq = np.clip(np.rint(w / scale), -32767, 32767).astype('<i2')
        buf += wq.tobytes()
        buf += struct.pack('<f', scale)
        buf += b.astype('<f4').tobytes()
    out_bytes = bytes(buf)
    if len(out_bytes) > 65536:
        raise ValueError(f'Binary exceeds 65536B: {len(out_bytes)}')
    out_path.write_bytes(out_bytes)
    sha = hashlib.sha256(out_bytes).hexdigest()
    return len(out_bytes), sha


def build_parity_samples(net: LeafValueNet, val_x: np.ndarray):
    rng = np.random.default_rng(20260799)
    idxs = rng.choice(len(val_x), size=5, replace=False)
    samples = []
    net.eval()
    with torch.no_grad():
        for i in idxs:
            vec = np.ascontiguousarray(val_x[i], dtype=np.float32)
            pred = float(net(torch.from_numpy(vec).unsqueeze(0)).item())
            samples.append({
                'feat': [round(float(v), 6) for v in vec],
                'pred': pred
            })
    return samples


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ga-dir', required=True)
    ap.add_argument('--gb-dir', required=True)
    ap.add_argument('--val-dir', required=True)
    ap.add_argument('--epochs', type=int, default=28)
    ap.add_argument('--batch-size', type=int, default=2048)
    ap.add_argument('--out', default=str(DEFAULT_OUT))
    args = ap.parse_args()

    out_path = Path(args.out).resolve()
    if out_path != DEFAULT_OUT.resolve():
        raise ValueError(f'Unauthorized output path: {out_path}')

    import torch_directml
    torch.set_num_threads(14)
    names = [torch_directml.device_name(i).rstrip('\x00') for i in range(torch_directml.device_count())]
    dml_idx = next(i for i, n in enumerate(names) if '7900' in n)
    device = torch_directml.device(dml_idx)

    torch.manual_seed(20260700)
    np_rng = np.random.default_rng(20260700)

    ga_data, ga_m = load_dir(Path(args.ga_dir))
    gb_data, gb_m = load_dir(Path(args.gb_dir))
    val_data, val_m = load_dir(Path(args.val_dir))

    train_seeds = list(ga_m['seeds']) + list(gb_m['seeds'])
    val_seeds = list(val_m['seeds'])
    if val_seeds != [20260799] or set(train_seeds).intersection(val_seeds):
        raise ValueError('Validation seed isolation failed')

    x_train = np.concatenate([ga_data[:, :112], gb_data[:, :112]], axis=0)
    y_train = np.concatenate([ga_data[:, 112], gb_data[:, 112]], axis=0)
    w_train = np.concatenate([
        np.full(len(ga_data), 1.0, dtype=np.float32),
        np.full(len(gb_data), 0.7, dtype=np.float32)
    ], axis=0)

    x_val = np.ascontiguousarray(val_data[:, :112], dtype=np.float32)
    y_val = np.ascontiguousarray(val_data[:, 112], dtype=np.float64)

    net = LeafValueNet().to(device)
    params = sum(p.numel() for p in net.parameters())
    opt = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=2e-4, foreach=False)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)

    print(json.dumps({
        'event': 'start',
        'device': names[dml_idx],
        'backend': 'DirectML',
        'parameters': params,
        'gaSamples': len(ga_data),
        'gbSamples': len(gb_data),
        'valSamples': len(val_data),
        'epochs': args.epochs,
        'batchSize': args.batch_size
    }), flush=True)

    t0 = time.monotonic()
    best_rmse = float('inf')
    best_epoch = 0
    best_state = None
    n_train = len(x_train)
    bs = args.batch_size

    for ep in range(1, args.epochs + 1):
        ep_t0 = time.monotonic()
        net.train()
        order = np_rng.permutation(n_train)
        total_loss = 0.0
        for st in range(0, n_train, bs):
            idx = order[st:st + bs]
            xb = torch.from_numpy(x_train[idx]).to(device)
            yb = torch.from_numpy(y_train[idx]).to(device)
            wb = torch.from_numpy(w_train[idx]).to(device)
            opt.zero_grad(set_to_none=True)
            pred = net(xb)
            per_sample = F.smooth_l1_loss(pred, yb, beta=0.30, reduction='none')
            loss = (per_sample * wb).sum() / wb.sum()
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2.0, foreach=False)
            opt.step()
            lv = float(loss.detach().cpu())
            if not math.isfinite(lv):
                raise ValueError('Non-finite training loss')
            total_loss += lv * len(idx)
        sched.step()
        ev = evaluate_split(net, x_val, y_val, device)
        ov = ev['overall']
        if ov['rmsePts'] < best_rmse:
            best_rmse = ov['rmsePts']
            best_epoch = ep
            best_state = {k: v.detach().cpu().clone() for k, v in net.state_dict().items()}
        print(json.dumps({
            'epoch': ep,
            'loss': total_loss / n_train,
            'valRmsePts': ov['rmsePts'],
            'valMaePts': ov['maePts'],
            'valR2': ov['r2'],
            'midR2': ev['mid']['r2'] if ev['mid'] else None,
            'endR2': ev['end']['r2'] if ev['end'] else None,
            'seconds': time.monotonic() - ep_t0
        }), flush=True)

    cpu_net = LeafValueNet()
    cpu_net.load_state_dict(best_state)
    cpu_net.eval()
    final_ev = evaluate_split(cpu_net, x_val, y_val, torch.device('cpu'))
    bin_bytes, bin_sha = export_hllv(cpu_net, out_path)
    parity = build_parity_samples(cpu_net, x_val)

    ov = final_ev['overall']
    meta = {
        'modelVersion': 'leaf-v1',
        'version': 1,
        'architecture': 'LeafMLP-112-96-48-1-LeakyReLU0.05',
        'parameters': params,
        'dims': list(DIMS),
        'backend': 'DirectML',
        'device': names[dml_idx],
        'torch': torch.__version__,
        'trainSeeds': train_seeds,
        'valSeeds': val_seeds,
        'gaSamples': int(len(ga_data)),
        'gbSamples': int(len(gb_data)),
        'valSamples': int(len(val_data)),
        'epochs': args.epochs,
        'bestEpoch': best_epoch,
        'trainSeconds': time.monotonic() - t0,
        'binaryBytes': bin_bytes,
        'binSha256': bin_sha,
        'valRmsePts': ov['rmsePts'],
        'valMaePts': ov['maePts'],
        'valR2': ov['r2'],
        'valZeroRmsePts': ov['zeroRmsePts'],
        'valRmseReduction': ov['rmseReduction'],
        'mid': final_ev['mid'],
        'end': final_ev['end'],
        'paritySamples': parity
    }
    meta_text = json.dumps(meta, separators=(',', ':'), allow_nan=False) + '\n'
    if len(meta_text.encode('utf-8')) > 8192:
        raise ValueError(f'Metadata exceeds 8192B: {len(meta_text.encode("utf-8"))}')
    meta_path = out_path.with_suffix('.meta.json')
    meta_path.write_text(meta_text, encoding='utf-8', newline='\n')
    print(json.dumps({
        'event': 'done',
        'out': str(out_path),
        'binaryBytes': bin_bytes,
        'binSha256': bin_sha,
        'bestEpoch': best_epoch,
        'overall': ov,
        'mid': final_ev['mid'],
        'end': final_ev['end']
    }), flush=True)


if __name__ == '__main__':
    main()
