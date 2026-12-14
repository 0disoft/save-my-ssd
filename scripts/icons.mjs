import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

// Rasterize the popup's pulse mark at toolbar and extension-manager sizes.
await mkdir('public/icon', { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const size of [16, 32, 48, 96, 128]) {
    const png = await page.evaluate(size => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.scale(size / 32, size / 32);
      ctx.fillStyle = '#11634e';
      ctx.beginPath();
      ctx.roundRect(0, 0, 32, 32, 8);
      ctx.fill();
      ctx.strokeStyle = '#edfff6';
      ctx.lineWidth = size === 16 ? 3 : 2.6;
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.stroke(new Path2D('M5 17H10L13 8L18 24L21 14L23 17H27'));
      return canvas.toDataURL().split(',')[1];
    }, size);
    await writeFile('public/icon/' + size + '.png', Buffer.from(png, 'base64'));
  }
} finally { await browser.close(); }
