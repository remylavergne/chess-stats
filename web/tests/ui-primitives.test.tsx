// @vitest-environment jsdom
// Coverage for the shadcn-style UI primitives under src/components/ui.
import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

class FakeResizeObserver {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation(
    () =>
      ({
        matches: false,
        media: "(prefers-color-scheme: dark)",
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList,
  );
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

describe("ButtonGroup", () => {
  test("renders a horizontal group by default with children and merged className", () => {
    render(
      <ButtonGroup className="extra">
        <Button>One</Button>
        <Button>Two</Button>
      </ButtonGroup>,
    );
    const group = screen.getByRole("group");
    expect(group).toHaveAttribute("data-slot", "button-group");
    expect(group).toHaveAttribute("data-orientation", "horizontal");
    expect(group).toHaveClass("extra");
    expect(screen.getByRole("button", { name: "One" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Two" })).toBeInTheDocument();
  });

  test("supports vertical orientation", () => {
    render(
      <ButtonGroup orientation="vertical">
        <Button>One</Button>
      </ButtonGroup>,
    );
    const group = screen.getByRole("group");
    expect(group).toHaveAttribute("data-orientation", "vertical");
    expect(group.className).toContain("flex-col");
  });
});

describe("ScrollArea", () => {
  test("renders children inside the viewport", () => {
    const { container } = render(
      <ScrollArea className="tall" data-testid="area">
        <div>scrollable content</div>
      </ScrollArea>,
    );
    const root = screen.getByTestId("area");
    expect(root).toHaveAttribute("data-slot", "scroll-area");
    expect(root).toHaveClass("tall");
    expect(screen.getByText("scrollable content")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="scroll-area-viewport"]')).not.toBeNull();
  });

  test("renders an explicit horizontal ScrollBar", async () => {
    const { container } = render(
      <ScrollArea type="always">
        <ScrollBar orientation="horizontal" forceMount className="hbar" />
        <div>body</div>
      </ScrollArea>,
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-slot="scroll-area-scrollbar"][data-orientation="horizontal"]'),
      ).not.toBeNull(),
    );
    expect(container.querySelector(".hbar")).not.toBeNull();
  });
});

describe("Tabs", () => {
  test("uncontrolled tabs switch content and hide inactive content", async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="one">
        <TabsList>
          <TabsTrigger value="one">First</TabsTrigger>
          <TabsTrigger value="two">Second</TabsTrigger>
        </TabsList>
        <TabsContent value="one">Panel one</TabsContent>
        <TabsContent value="two">Panel two</TabsContent>
      </Tabs>,
    );
    expect(screen.getByText("Panel one")).toBeInTheDocument();
    expect(screen.queryByText("Panel two")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Second" }));
    expect(screen.getByText("Panel two")).toBeInTheDocument();
    expect(screen.queryByText("Panel one")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Second" })).toHaveAttribute("data-state", "active");
  });

  test("controlled tabs call onValueChange and render the active panel", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    function Controlled() {
      const [value, setValue] = useState("one");
      return (
        <Tabs
          value={value}
          onValueChange={(v) => {
            onValueChange(v);
            setValue(v);
          }}
        >
          <TabsList variant="line">
            <TabsTrigger value="one">First</TabsTrigger>
            <TabsTrigger value="two">Second</TabsTrigger>
          </TabsList>
          <TabsContent value="one">Panel one</TabsContent>
          <TabsContent value="two">Panel two</TabsContent>
        </Tabs>
      );
    }
    render(<Controlled />);
    expect(screen.queryByText("Panel two")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Second" }));
    expect(onValueChange).toHaveBeenCalledWith("two");
    expect(screen.getByText("Panel two")).toBeInTheDocument();
  });

  test("disabled tab cannot be activated", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Tabs defaultValue="one" onValueChange={onValueChange}>
        <TabsList>
          <TabsTrigger value="one">First</TabsTrigger>
          <TabsTrigger value="two" disabled>
            Second
          </TabsTrigger>
        </TabsList>
        <TabsContent value="one">Panel one</TabsContent>
        <TabsContent value="two">Panel two</TabsContent>
      </Tabs>,
    );
    const disabled = screen.getByRole("tab", { name: "Second" });
    expect(disabled).toBeDisabled();
    await user.click(disabled);
    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByText("Panel one")).toBeInTheDocument();
  });

  test("vertical orientation is exposed on the root", () => {
    render(
      <Tabs orientation="vertical" defaultValue="one">
        <TabsList>
          <TabsTrigger value="one">First</TabsTrigger>
        </TabsList>
        <TabsContent value="one">Panel one</TabsContent>
      </Tabs>,
    );
    expect(screen.getByRole("tablist").parentElement).toHaveAttribute(
      "data-orientation",
      "vertical",
    );
  });
});

describe("Card", () => {
  test("renders header/title/description/action/content/footer", () => {
    render(
      <Card className="my-card">
        <CardHeader>
          <CardTitle>Card Title</CardTitle>
          <CardDescription>Card description</CardDescription>
          <CardAction>
            <Button size="sm">Act</Button>
          </CardAction>
        </CardHeader>
        <CardContent>Card body</CardContent>
        <CardFooter>Card footer</CardFooter>
      </Card>,
    );
    const card = screen.getByText("Card body").closest('[data-slot="card"]')!;
    expect(card).toHaveAttribute("data-size", "default");
    expect(card).toHaveClass("my-card");
    expect(screen.getByText("Card Title")).toHaveAttribute("data-slot", "card-title");
    expect(screen.getByText("Card description")).toHaveAttribute("data-slot", "card-description");
    expect(screen.getByText("Card footer")).toHaveAttribute("data-slot", "card-footer");
    expect(screen.getByRole("button", { name: "Act" })).toBeInTheDocument();
    expect(document.querySelector('[data-slot="card-action"]')).not.toBeNull();
  });

  test("supports small size", () => {
    render(<Card size="sm">Small card</Card>);
    expect(screen.getByText("Small card")).toHaveAttribute("data-size", "sm");
  });
});

describe("Table", () => {
  test("renders all table parts with expected slots", () => {
    render(
      <Table className="tbl">
        <TableCaption>Caption text</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow data-state="selected">
            <TableCell>Alice</TableCell>
          </TableRow>
          <TableRow>
            <TableCell>Bob</TableCell>
          </TableRow>
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>Total</TableCell>
          </TableRow>
        </TableFooter>
      </Table>,
    );
    const table = screen.getByRole("table");
    expect(table).toHaveAttribute("data-slot", "table");
    expect(table).toHaveClass("tbl");
    expect(table.parentElement).toHaveAttribute("data-slot", "table-container");
    expect(screen.getByText("Name").closest("thead")).toHaveAttribute("data-slot", "table-header");
    expect(screen.getByText("Alice").closest("tbody")).toHaveAttribute("data-slot", "table-body");
    expect(screen.getByText("Total").closest("tfoot")).toHaveAttribute("data-slot", "table-footer");
    expect(screen.getByText("Alice")).toHaveAttribute("data-slot", "table-cell");
    expect(screen.getByText("Name")).toHaveAttribute("data-slot", "table-head");
    expect(screen.getByText("Caption text")).toHaveAttribute("data-slot", "table-caption");
    expect(screen.getByText("Alice").closest("tr")).toHaveAttribute("data-state", "selected");
  });
});

describe("Badge", () => {
  test.each(["default", "secondary", "destructive", "outline", "ghost", "link"] as const)(
    "renders %s variant",
    (variant) => {
      render(<Badge variant={variant}>Label</Badge>);
      const badge = screen.getByText("Label");
      expect(badge).toHaveAttribute("data-slot", "badge");
      expect(badge).toHaveAttribute("data-variant", variant);
    },
  );

  test("supports asChild", () => {
    render(
      <Badge asChild>
        <a href="/x">Link badge</a>
      </Badge>,
    );
    const el = screen.getByText("Link badge");
    expect(el.tagName).toBe("A");
    expect(el).toHaveAttribute("data-slot", "badge");
  });
});

describe("Button", () => {
  test.each(["default", "outline", "secondary", "ghost", "destructive", "link"] as const)(
    "renders %s variant",
    (variant) => {
      render(<Button variant={variant}>Click</Button>);
      const btn = screen.getByRole("button", { name: "Click" });
      expect(btn).toHaveAttribute("data-variant", variant);
    },
  );

  test.each([
    "default",
    "xs",
    "sm",
    "lg",
    "icon",
    "icon-xs",
    "icon-sm",
    "icon-lg",
  ] as const)("renders %s size", (size) => {
    render(<Button size={size}>Sized</Button>);
    expect(screen.getByRole("button", { name: "Sized" })).toHaveAttribute("data-size", size);
  });

  test("supports asChild and forwards click", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn((e: React.MouseEvent) => e.preventDefault());
    render(
      <Button asChild variant="outline" onClick={onClick}>
        <a href="/go">Go</a>
      </Button>,
    );
    const link = screen.getByRole("link", { name: "Go" });
    expect(link).toHaveAttribute("data-slot", "button");
    await user.click(link);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("Input", () => {
  test("renders an input, forwards type and accepts typing", async () => {
    const user = userEvent.setup();
    render(<Input type="search" placeholder="Search" className="in" />);
    const input = screen.getByPlaceholderText("Search");
    expect(input).toHaveAttribute("type", "search");
    expect(input).toHaveAttribute("data-slot", "input");
    expect(input).toHaveClass("in");
    await user.type(input, "abc");
    expect(input).toHaveValue("abc");
  });
});

describe("Select", () => {
  test("opens, shows options, and selects one", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Select onValueChange={onValueChange}>
        <SelectTrigger size="sm">
          <SelectValue placeholder="Pick one" />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            <SelectLabel>Fruits</SelectLabel>
            <SelectItem value="apple">Apple</SelectItem>
            <SelectItem value="banana" hideIndicator>
              Banana
            </SelectItem>
          </SelectGroup>
          <SelectSeparator />
          <SelectScrollUpButton />
          <SelectScrollDownButton />
        </SelectContent>
      </Select>,
    );
    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveAttribute("data-size", "sm");
    expect(trigger).toHaveTextContent("Pick one");
    await user.click(trigger);
    const option = await screen.findByRole("option", { name: "Apple" });
    expect(screen.getByText("Fruits")).toBeInTheDocument();
    await user.click(option);
    expect(onValueChange).toHaveBeenCalledWith("apple");
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: "Apple" })).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveTextContent("Apple");
  });
});

describe("Separator", () => {
  test("renders horizontal decorative separator by default", () => {
    const { container } = render(<Separator className="sep" />);
    const sep = container.querySelector('[data-slot="separator"]')!;
    expect(sep).not.toBeNull();
    expect(sep).toHaveAttribute("data-orientation", "horizontal");
    expect(sep).toHaveClass("sep");
    expect(sep).toHaveAttribute("role", "none");
  });

  test("renders vertical non-decorative separator with role", () => {
    render(<Separator orientation="vertical" decorative={false} />);
    const sep = screen.getByRole("separator");
    expect(sep).toHaveAttribute("data-orientation", "vertical");
    expect(sep).toHaveAttribute("aria-orientation", "vertical");
  });
});

describe("Tooltip", () => {
  test("shows content on hover and hides on unhover", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <Tooltip>
          <TooltipTrigger>Hover me</TooltipTrigger>
          <TooltipContent sideOffset={4}>Tooltip body</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Hover me" });
    await user.hover(trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Tooltip body");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  });

  test("shows content on keyboard focus", async () => {
    const user = userEvent.setup();
    render(
      <Tooltip>
        <TooltipTrigger>Focus me</TooltipTrigger>
        <TooltipContent>Focus body</TooltipContent>
      </Tooltip>,
    );
    const trigger = screen.getByRole("button", { name: "Focus me" });
    fireEvent.focus(trigger);
    await user.tab();
    expect(await screen.findByText("Focus body")).toBeInTheDocument();
  });
});
