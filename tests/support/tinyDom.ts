// Just enough of a browser page for react-dom's client renderer, so a test can keep a
// component on screen while time passes. The suite runs in plain Node, with no DOM.

class TinyNode extends EventTarget {
  parentNode: TinyNode | null = null;
  childNodes: TinyNode[] = [];
  style = {};
  namespaceURI = "http://www.w3.org/1999/xhtml";
  nodeName: string;
  private text = "";

  constructor(
    readonly nodeType: number,
    readonly ownerDocument: TinyNode | null,
    name: string,
  ) {
    super();
    this.nodeName = name.toUpperCase();
  }

  get tagName() {
    return this.nodeName;
  }
  get textContent(): string {
    return this.text + this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    this.text = value;
  }
  get nodeValue() {
    return this.text;
  }
  set nodeValue(value: string) {
    this.text = value;
  }

  appendChild(node: TinyNode) {
    return this.insertBefore(node, null);
  }
  insertBefore(node: TinyNode, before: TinyNode | null) {
    node.parentNode?.removeChild(node);
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: TinyNode) {
    this.childNodes = this.childNodes.filter((c) => c !== node);
    node.parentNode = null;
    return node;
  }
  setAttribute() {}
  removeAttribute() {}
}

/** A visible page: its `window`, its `document`, and an element to render into. */
export function tinyPage() {
  const doc = Object.assign(new TinyNode(9, null, "#document"), {
    visibilityState: "visible",
    createElement: (name: string) => new TinyNode(1, doc, name),
    createTextNode: (text: string) => {
      const node = new TinyNode(3, doc, "#text");
      node.nodeValue = text;
      return node;
    },
  }) as TinyNode & { visibilityState: string; createElement(name: string): TinyNode };
  const win = Object.assign(new EventTarget(), {
    document: doc,
    HTMLIFrameElement: class {},
    localStorage: { getItem: () => null, setItem: () => {} },
  });
  return { window: win, document: doc, container: doc.createElement("div") };
}
