export const id = (name: string) => document.getElementById(name)!;
export const element = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.createElement(tag);
export function setText(name: string, value: string | null) {
  id(name).textContent = value;
}
