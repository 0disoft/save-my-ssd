const net = require('node:net');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const [pid, xpi] = process.argv.slice(2);
const socket = net.connect(2828, '127.0.0.1');
let buffer = Buffer.alloc(0), sequence = 0, pending;
const timeout = setTimeout(() => socket.destroy(new Error('Firefox timeout')), 60000);
function receive() {
  return new Promise((resolve,reject) => { pending = {resolve,reject}; });
}
socket.on('data', bytes => {
  buffer = Buffer.concat([buffer, bytes]);
  const pos = buffer.indexOf(58);
  if (pos < 0) return;
  const end = pos + 1 + Number(buffer.subarray(0,pos).toString());
  if (buffer.length < end) return;
  const frame = JSON.parse(buffer.subarray(pos+1,end));
  buffer = buffer.subarray(end);
  if (pending) { pending.resolve(frame); pending = undefined; }
});
socket.on('error', error => pending?.reject(error));
socket.on('close', () => pending?.reject(Error('Firefox closed')));
async function send(method, params) {
  const body = JSON.stringify([0, ++sequence, method, params]);
  const response = receive();
  socket.write(Buffer.byteLength(body) + ':' + body);
  const [type, number, error, result] = await response;
  if (type !== 1 || number !== sequence || error) throw Error(method + ': ' + (error?.message || 'unexpected reply'));
  return result;
}
async function install() {
  if ((await receive()).marionetteProtocol !== 3) throw Error('Unexpected Firefox protocol');
  const session = await send('WebDriver:NewSession', {capabilities:{alwaysMatch:{}}});
  if (session.capabilities['moz:processID'] !== Number(pid)) throw Error('Different Firefox process');
  try {
    const result = await send('Addon:Install', {path:xpi, temporary:false});
    if (result.value !== 'save-my-ssd@save-my-ssd.local') throw Error('Unexpected extension ID');
    await wait(3000);
  } finally {
    await send('Marionette:Quit', {flags:['eAttemptQuit']});
  }
}
install().catch(error => {console.error(error.message); process.exitCode=1;})
  .finally(() => {clearTimeout(timeout); socket.destroy();});
