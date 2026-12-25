/**
 * Stage 93 Task 3.1: Convert pokers PNG to WebP using Pillow
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const POKERS_DIR = path.join(__dirname, '..', 'pokers');
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const HUOLONG_DIR = path.join(PUBLIC_DIR, 'huolong');

// Debug: print resolved paths
console.log('POKERS_DIR:', POKERS_DIR);
console.log('Exists:', fs.existsSync(POKERS_DIR));

function findPngFiles(dir) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      files.push(...findPngFiles(fullPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) {
      files.push(fullPath);
    }
  }
  return files;
}

async function convertWithPillow(pngPath, webpPath) {
  const tmpScript = path.join(require('os').tmpdir(), 'convert-webp-' + Date.now() + '.py');
  const pyCode = 'from PIL import Image\nimg = Image.open(r"' + pngPath + '")\nimg.save(r"' + webpPath + '", "WEBP", quality=82)\n';
  fs.writeFileSync(tmpScript, pyCode);
  try {
    execSync('python "' + tmpScript + '"', { stdio: 'pipe' });
  } finally {
    try { fs.unlinkSync(tmpScript); } catch (_) {}
  }
}

async function main() {
  console.log('=== Stage 93 Pokers WebP Conversion ===\n');

  // Debug: check subdirectories
  const dogsDir = path.join(POKERS_DIR, 'dogs');
  const doraDir = path.join(POKERS_DIR, 'dora');
  const dora2Dir = path.join(POKERS_DIR, 'dora2');
  console.log('dogs exists:', fs.existsSync(dogsDir));
  console.log('dora exists:', fs.existsSync(doraDir));
  console.log('dora2 exists:', fs.existsSync(dora2Dir));

  // Scan all relevant directories
  const pngFiles = [
    ...findPngFiles(POKERS_DIR),
    ...findPngFiles(path.join(HUOLONG_DIR, 'dora')),
    ...findPngFiles(path.join(HUOLONG_DIR, 'dogs')),
    ...findPngFiles(path.join(HUOLONG_DIR, 'dora2'))
  ];

  console.log('Found ' + pngFiles.length + ' PNG files');

  if (pngFiles.length === 0) {
    console.log('Nothing to convert');
    process.exit(0);
  }

  console.log('Using: Pillow\n');

  let totalOriginalSize = 0;
  let totalWebpSize = 0;
  let convertedCount = 0;
  let failedFiles = [];

  for (const pngPath of pngFiles) {
    const webpPath = pngPath.replace(/\.png$/i, '.webp');
    const relPath = path.relative(path.join(POKERS_DIR, '..'), pngPath);

    try {
      await convertWithPillow(pngPath, webpPath);
      const stat = fs.statSync(webpPath);
      if (stat.size === 0) throw new Error('Empty webp');

      const origSize = fs.statSync(pngPath).size;
      totalOriginalSize += origSize;
      totalWebpSize += stat.size;
      convertedCount++;

      const ratio = ((1 - stat.size / origSize) * 100).toFixed(1);
      console.log('  OK ' + relPath + ': ' + origSize + 'B -> ' + stat.size + 'B (' + ratio + '%)');
    } catch (err) {
      console.error('  FAIL ' + relPath + ': ' + err.message);
      failedFiles.push(relPath);
      try { fs.unlinkSync(webpPath); } catch (_) {}
    }
  }

  console.log('\nConverted: ' + convertedCount + '/' + pngFiles.length);
  if (failedFiles.length > 0) {
    console.error('Failed: ' + failedFiles.join(', '));
    process.exit(1);
  }

  // Delete redundant PNGs
  console.log('\nDeleting redundant PNGs...');
  let deletedCount = 0;
  for (const pngPath of pngFiles) {
    const webpPath = pngPath.replace(/\.png$/i, '.webp');
    if (fs.existsSync(webpPath)) {
      fs.unlinkSync(pngPath);
      deletedCount++;
    }
  }
  console.log('Deleted ' + deletedCount + ' PNG files');

  const origMB = (totalOriginalSize / 1024 / 1024).toFixed(2);
  const webpMB = (totalWebpSize / 1024 / 1024).toFixed(2);
  const ratio = ((1 - totalWebpSize / totalOriginalSize) * 100).toFixed(1);

  console.log('\n=== Size Comparison ===');
  console.log('Original PNG: ' + origMB + ' MB');
  console.log('WebP:         ' + webpMB + ' MB');
  console.log('Compression:  ' + ratio + '%');
  console.log('Saved:        ' + ((totalOriginalSize - totalWebpSize) / 1024 / 1024).toFixed(2) + ' MB');

  // Update utils.js references from .png to .webp
  console.log('\n=== Updating utils.js references ===');
  const utilsPath = path.join(HUOLONG_DIR, 'js', 'utils.js');
  if (fs.existsSync(utilsPath)) {
    let content = fs.readFileSync(utilsPath, 'utf8');
    const before = content;
    content = content.replace(/(\/huolong\/(?:dora|dogs|dora2)\/[^"'\s]*?)\.png/gi, '$1.webp');
    if (content !== before) {
      fs.writeFileSync(utilsPath, content, 'utf8');
      console.log('Updated utils.js PNG -> WebP references');
    } else {
      console.log('No PNG references to update in utils.js');
    }
  }

  // Static check for dead links
  console.log('\n=== Zero 404 Check ===');
  const deadLinks = [];

  function scanDir(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        scanDir(fullPath);
      } else if (entry.isFile() && /\.(js|html|css)$/i.test(entry.name)) {
        const fileContent = fs.readFileSync(fullPath, 'utf8');
        const pngRefs = fileContent.match(/\/huolong\/(?:dora|dogs|dora2)\/[^"'\s]*?\.png/gi) || [];
        for (const ref of pngRefs) {
          const absPath = path.join(PUBLIC_DIR, '..', ref.replace(/^\//, ''));
          if (!fs.existsSync(absPath)) {
            deadLinks.push({ file: path.relative(PUBLIC_DIR, fullPath), ref });
          }
        }
      }
    }
  }

  scanDir(PUBLIC_DIR);

  if (deadLinks.length > 0) {
    console.error('Dead links found:');
    for (const link of deadLinks) console.error('  ' + link.file + ': ' + link.ref);
    process.exit(1);
  } else {
    console.log('No dead .png links found');
  }

  console.log('\n=== Done ===');
}

main().catch(err => {
  console.error('Error:', err.message || err);
  process.exit(1);
});
