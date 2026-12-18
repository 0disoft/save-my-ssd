const byteFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });

export function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return byteFormat.format(bytes) + ' ' + units[unit];
}
