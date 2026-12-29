export async function apply(message: object) {
  if (!await browser.runtime.sendMessage(message)) throw Error();
}
