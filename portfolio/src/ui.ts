interface ElementOptions {
  className?: string;
  text?: string;
}

export function createElement<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  options: ElementOptions = {}
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (options.className) element.className = options.className;
  if (options.text !== undefined) element.textContent = options.text;
  return element;
}

interface ButtonOptions {
  className?: string;
  label?: string;
  type?: "button" | "submit" | "reset";
}

export function createButton(document: Document, options: ButtonOptions = {}): HTMLButtonElement {
  const button = createElement(document, "button", { className: options.className });
  button.type = options.type || "button";
  if (options.label) button.setAttribute("aria-label", options.label);
  return button;
}
