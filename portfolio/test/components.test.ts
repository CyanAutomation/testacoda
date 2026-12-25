import test from "node:test";
import assert from "node:assert/strict";
import {
  bindGalleryArrowNavigation,
  createMetricTile,
  createProjectCard,
  ProjectNavigation,
  resolveSelectedProjectId
} from "../src/components.ts";
import { filterProjects } from "../src/data.ts";

class FakeClassList {
  private values = new Set<string>();

  toggle(name: string, enabled: boolean): void {
    if (enabled) this.values.add(name);
    else this.values.delete(name);
  }

  contains(name: string): boolean {
    return this.values.has(name);
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this);
  }
}

class FakeElement {
  readonly dataset: Record<string, string> = {};
  readonly classList = new FakeClassList();
  readonly attributes = new Map<string, string>();
  readonly children = { item: (index: number) => this.childNodes[index] || null };
  readonly childNodes: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  className = "";
  type = "";
  textContent = "";
  private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
  }

  append(...elements: FakeElement[]): void {
    for (const element of elements) this.insertBefore(element, null);
  }

  insertBefore(element: FakeElement, before: FakeElement | null): void {
    element.parentElement?.removeChild(element);
    const index = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(index, 0, element);
    element.parentElement = this;
  }

  removeChild(element: FakeElement): void {
    const index = this.childNodes.indexOf(element);
    if (index >= 0) this.childNodes.splice(index, 1);
    element.parentElement = null;
    if (this.ownerDocument.activeElement === element) this.ownerDocument.activeElement = null;
  }

  remove(): void {
    this.parentElement?.removeChild(this);
  }

  contains(element: FakeElement | Element | null): boolean {
    if (element === this) return true;
    return this.childNodes.some((child) => child.contains(element));
  }

  closest<T extends FakeElement = FakeElement>(selector: string): T | null {
    let current: FakeElement | null = this;
    while (current) {
      if (selector === "button[data-project-id]" &&
          current.tagName.toUpperCase() === "BUTTON" && current.dataset.projectId) {
        return current as T;
      }
      current = current.parentElement;
    }
    return null;
  }

  querySelector<T extends FakeElement = FakeElement>(selector: string): T | null {
    for (const child of this.childNodes) {
      if ((selector === "small" && child.tagName.toUpperCase() === "SMALL") ||
          (selector === ".project-nav__name" && child.className === "project-nav__name")) {
        return child as T;
      }
      const nested = child.querySelector<T>(selector);
      if (nested) return nested;
    }
    return null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) || null;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    let listeners = this.listeners.get(type);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(type, listeners);
    }
    listeners.add(listener);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const listeners = this.listeners.get(type);
    if (!listeners) return;
    listeners.delete(listener);
    if (!listeners.size) this.listeners.delete(type);
  }

  dispatchClick(target: EventTarget): void {
    const event = { target } as unknown as MouseEvent;
    for (const listener of this.listeners.get("click") || []) {
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
  }
}

test("fake elements dispatch multiple listeners and remove only the requested listener", () => {
  const root = new FakeElement("NAV", new FakeDocument());
  const calls: string[] = [];
  const first = () => calls.push("first");
  const second = () => calls.push("second");

  root.addEventListener("click", first);
  root.addEventListener("click", second);
  root.dispatchClick(root as unknown as EventTarget);
  root.removeEventListener("click", first);
  root.dispatchClick(root as unknown as EventTarget);

  assert.deepEqual(calls, ["first", "second", "second"]);
});

class FakeGallery {
  listener: ((event: KeyboardEvent) => void) | null = null;
  inside = new Set<EventTarget>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    assert.equal(type, "keydown");
    this.listener = listener as (event: KeyboardEvent) => void;
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    assert.equal(type, "keydown");
    if (this.listener === listener) this.listener = null;
  }

  contains(target: EventTarget | null): boolean {
    return target !== null && this.inside.has(target);
  }

  dispatch(key: string, target: EventTarget): { prevented: boolean } {
    let prevented = false;
    this.listener?.({
      key,
      target,
      preventDefault: () => { prevented = true; }
    } as KeyboardEvent);
    return { prevented };
  }

}

test("selected project identity survives filtering and clearing", () => {
  const all = [
    { name: "alpha", category: "tools", description: "first project" },
    { name: "beta", category: "games", description: "beta project" },
    { name: "gamma", category: "games", description: "gamma project" }
  ];
  const filtered = filterProjects(all, "project", "games");
  assert.equal(resolveSelectedProjectId(filtered.map((repo) => repo.name), "gamma"), "gamma");

  const narrowed = filterProjects(all, "beta", "games");
  assert.equal(resolveSelectedProjectId(narrowed.map((repo) => repo.name), "gamma"), "beta");

  const cleared = filterProjects(all, "", "");
  assert.equal(resolveSelectedProjectId(cleared.map((repo) => repo.name), "beta"), "beta");
  assert.equal(resolveSelectedProjectId(filterProjects(all, "missing", ""), "beta"), null);
});

test("project navigation reuses keyed buttons and restores focus across filtering", () => {
  const document = new FakeDocument();
  const root = new FakeElement("NAV", document);
  const selected: string[] = [];
  const navigation = new ProjectNavigation(root as unknown as HTMLElement, (id) => selected.push(id));
  const all = [
    { id: "alpha", label: "Alpha" },
    { id: "beta", label: "Beta" }
  ];

  navigation.render(all, "alpha");
  const alphaButton = root.children.item(0);
  const betaButton = root.children.item(1);
  assert.ok(alphaButton && betaButton);
  assert.equal(alphaButton.getAttribute("aria-current"), "true");
  assert.equal(betaButton.getAttribute("aria-current"), "false");
  assert.equal(alphaButton.type, "button");

  betaButton.focus();
  navigation.render(all, "beta");
  assert.strictEqual(root.children.item(1), betaButton);
  assert.strictEqual(document.activeElement, betaButton);
  root.dispatchClick(betaButton);
  assert.equal(betaButton.getAttribute("aria-current"), "true");

  alphaButton.focus();
  navigation.render([{ id: "beta", label: "Beta" }], "beta");
  assert.strictEqual(root.children.item(0), betaButton);
  assert.strictEqual(document.activeElement, betaButton);

  navigation.render(all, "beta");
  assert.strictEqual(root.children.item(1), betaButton);
  assert.strictEqual(document.activeElement, betaButton);
  navigation.destroy();
  assert.deepEqual(selected, ["beta"]);
});

test("gallery arrow navigation handles only gallery keys outside editable controls", () => {
  const gallery = new FakeGallery();
  const button = { tagName: "BUTTON", isContentEditable: false } as unknown as EventTarget;
  const input = { tagName: "INPUT", isContentEditable: false } as unknown as EventTarget;
  const outsideButton = { tagName: "BUTTON", isContentEditable: false } as unknown as EventTarget;
  gallery.inside.add(button);
  gallery.inside.add(input);
  const moves: number[] = [];
  const unbind = bindGalleryArrowNavigation(
    gallery as unknown as HTMLElement,
    (direction) => moves.push(direction)
  );

  assert.deepEqual(gallery.dispatch("ArrowRight", button), { prevented: true });
  assert.deepEqual(gallery.dispatch("ArrowLeft", input), { prevented: false });
  assert.deepEqual(gallery.dispatch("ArrowLeft", outsideButton), { prevented: false });
  assert.deepEqual(gallery.dispatch("Escape", button), { prevented: false });
  assert.deepEqual(moves, [1]);

  unbind();
  assert.equal(gallery.listener, null);
});

test("gallery arrow navigation leaves contenteditable text alone", () => {
  const gallery = new FakeGallery();
  const editable = { tagName: "DIV", isContentEditable: true } as unknown as EventTarget;
  gallery.inside.add(editable);
  const moves: number[] = [];
  bindGalleryArrowNavigation(gallery as unknown as HTMLElement, (direction) => moves.push(direction));

  assert.deepEqual(gallery.dispatch("ArrowLeft", editable), { prevented: false });
  assert.deepEqual(moves, []);
});

// Contract: docs/test-contracts.md#portfolio-components-01
test("project cards and metric tiles use reusable native elements and text content", () => {
  const document = new FakeDocument();
  const dom = document as unknown as Document;
  const card = createProjectCard(dom, {
    id: "example", category: "Tools", title: "<Example>", description: "A project"
  }) as unknown as FakeElement;
  assert.equal(card.tagName, "button");
  assert.equal(card.type, "button");
  assert.equal(card.dataset.projectId, "example");
  assert.equal(card.childNodes[1].textContent, "<Example>");

  const tile = createMetricTile(dom, "SOURCE LINES", "—", "Pending");
  const element = tile.element as unknown as FakeElement;
  assert.deepEqual(element.childNodes.map((child) => child.textContent), ["SOURCE LINES", "—", "Pending"]);
  tile.update("42", "Measured");
  assert.deepEqual(element.childNodes.map((child) => child.textContent), ["SOURCE LINES", "42", "Measured"]);
});
