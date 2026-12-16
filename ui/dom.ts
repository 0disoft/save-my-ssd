const elements = document.querySelectorAll<HTMLElement>('[id]');
export const id = (name: string | number) => typeof name === 'number' ? elements[name]! : document.getElementById(name)!;
export const element = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.createElement(tag);
export function setText(name: string, value: string | null) {
  id(name).textContent = value;
}
