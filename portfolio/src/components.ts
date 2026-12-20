import { keyboardDirection } from "./presentation.ts";

export interface ButtonOptions {
  className?: string;
  label?: string;
  type?: "button" | "submit" | "reset";
}

export function createButton(document: Document, options: ButtonOptions = {}): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = options.type || "button";
  if (options.className) button.className = options.className;
  if (options.label) button.setAttribute("aria-label", options.label);
  return button;
}

export interface ProjectNavigationItem {
  id: string;
  label: string;
}

export class ProjectNavigation {
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly root: HTMLElement;
  private readonly onSelect: (projectId: string) => void;
  private readonly onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!target || typeof target !== "object" || !("closest" in target)) return;
    const element = target as Element;
    const button = element.closest<HTMLButtonElement>("button[data-project-id]");
    const projectId = button?.dataset.projectId;
    if (projectId && button && this.root.contains(button)) this.onSelect(projectId);
  };

  constructor(root: HTMLElement, onSelect: (projectId: string) => void) {
    this.root = root;
    this.onSelect = onSelect;
    this.root.addEventListener("click", this.onClick);
  }

  render(items: readonly ProjectNavigationItem[], selectedId: string | null): void {
    const active = this.root.ownerDocument.activeElement;
    const focusWasInNavigation = Boolean(active && this.root.contains(active));
    const focusedButton = active && "closest" in active
      ? (active as Element).closest<HTMLButtonElement>("button[data-project-id]")
      : null;
    const focusedId = focusedButton?.dataset.projectId || null;
    const nextIds = new Set(items.map((item) => item.id));
    const nextButtons: HTMLButtonElement[] = [];

    items.forEach((item, index) => {
      let button = this.buttons.get(item.id);
      if (!button) {
        button = createButton(this.root.ownerDocument, { className: "project-nav__button" });
        const ordinal = this.root.ownerDocument.createElement("small");
        const name = this.root.ownerDocument.createElement("span");
        name.className = "project-nav__name";
        button.append(ordinal, name);
        this.buttons.set(item.id, button);
      }

      button.dataset.projectId = item.id;
      button.dataset.index = String(index);
      button.classList.toggle("active", item.id === selectedId);
      button.setAttribute("aria-current", item.id === selectedId ? "true" : "false");
      const ordinal = button.querySelector("small");
      const name = button.querySelector(".project-nav__name");
      if (ordinal) ordinal.textContent = String(index + 1).padStart(2, "0");
      if (name) name.textContent = item.label;
      nextButtons.push(button);
    });

    const toRemove = [...this.buttons.keys()].filter((id) => !nextIds.has(id));
    for (const id of toRemove) {
      this.buttons.get(id)?.remove();
      this.buttons.delete(id);
    }

    nextButtons.forEach((button, index) => {
      const current = this.root.children.item(index);
      if (current !== button) this.root.insertBefore(button, current);
    });

    if (focusWasInNavigation) {
      const restoreId = focusedId && nextIds.has(focusedId) ? focusedId : selectedId;
      if (restoreId) this.buttons.get(restoreId)?.focus({ preventScroll: true });
    }
  }

  destroy(): void {
    this.root.removeEventListener("click", this.onClick);
    this.buttons.clear();
  }
}

export function resolveSelectedProjectId(
  projectIds: readonly string[],
  selectedId: string | null | undefined
): string | null {
  if (!projectIds.length) return null;
  return selectedId && projectIds.includes(selectedId) ? selectedId : projectIds[0];
}

export function bindGalleryArrowNavigation(
  gallery: HTMLElement,
  move: (direction: -1 | 1) => void
): () => void {
  const onKeydown = (event: KeyboardEvent): void => {
    const target = event.target;
    if (!target || typeof target !== "object" || !("tagName" in target)) return;
    const element = target as HTMLElement;
    if (!gallery.contains(element)) return;
    const direction = keyboardDirection(event.key, element.tagName, element.isContentEditable);
    if (!direction) return;
    event.preventDefault();
    move(direction);
  };
  gallery.addEventListener("keydown", onKeydown);
  return () => gallery.removeEventListener("keydown", onKeydown);
}
