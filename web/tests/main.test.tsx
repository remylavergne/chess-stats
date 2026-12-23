// @vitest-environment jsdom
// Locks the app bootstrap: main.tsx mounts StrictMode → LangProvider → App
// into #root. Imported dynamically because the module renders on import.
import { afterEach, expect, test, vi } from "vitest";
import { StrictMode, type ReactElement } from "react";

const h = vi.hoisted(() => ({ render: vi.fn(), createRoot: vi.fn() }));
vi.mock("react-dom/client", () => ({
  createRoot: (el: Element) => {
    h.createRoot(el);
    return { render: h.render };
  },
}));

afterEach(() => {
  document.body.innerHTML = "";
  vi.resetModules();
});

test("mounts App inside LangProvider and StrictMode on #root", async () => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);

  await import("@/main");

  expect(h.createRoot).toHaveBeenCalledWith(root);
  expect(h.render).toHaveBeenCalledTimes(1);
  // element tree is built by main.tsx and never rendered here: the element
  // types are known at this boundary
  type Wrapped = ReactElement<{ children: ReactElement }>;
  const tree: ReactElement<{ children: Wrapped }> = h.render.mock.calls[0][0];
  expect(tree.type).toBe(StrictMode);
  const nameOf = (type: ReactElement["type"]): string =>
    typeof type === "function" ? type.name : type;
  const provider = tree.props.children;
  expect(nameOf(provider.type)).toBe("LangProvider");
  const app = provider.props.children;
  expect(nameOf(app.type)).toBe("App");
});
