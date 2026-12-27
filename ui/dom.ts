const elements = document.querySelectorAll<HTMLElement>('[id]');
export const id = (name: string | number) => typeof name === 'number' ? elements[name]! : document.getElementById(name)!;
export const element = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.createElement(tag);
export function setText(name: string, value: string | null) {
  const node = id(name);
  if (node.textContent !== value) node.textContent = value;
}

export function cloneRow(template: HTMLElement) {
  return (template as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement;
}
