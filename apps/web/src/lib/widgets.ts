export type WidgetType =
  | "heading"
  | "text"
  | "image"
  | "button"
  | "divider"
  | "spacer"
  | "container"
  | "list"
  | "form"
  | "stats"
  | "alert"
  | "embed";

export type Widget = {
  id: string;
  type: WidgetType;
  props: Record<string, unknown>;
  children?: Widget[];
};

export type WidgetDefinition = {
  label: string;
  category: "basic" | "data" | "custom";
  defaults: Record<string, unknown>;
  fields: string[];
};

export const WIDGETS: Record<WidgetType, WidgetDefinition> = {
  heading: { label: "Heading", category: "basic", defaults: { text: "Your title", level: 2 }, fields: ["text", "level"] },
  text: { label: "Text", category: "basic", defaults: { text: "Describe your page here." }, fields: ["text"] },
  image: { label: "Image", category: "basic", defaults: { url: "", alt: "Image" }, fields: ["url", "alt"] },
  button: { label: "Button", category: "basic", defaults: { label: "Learn more", href: "#" }, fields: ["label", "href"] },
  divider: { label: "Divider", category: "basic", defaults: {}, fields: [] },
  spacer: { label: "Spacer", category: "basic", defaults: { height: 24 }, fields: ["height"] },
  container: { label: "Container", category: "basic", defaults: { columns: 2, gap: 16 }, fields: ["columns", "gap"] },
  list: { label: "Record list", category: "data", defaults: { title: "Records", limit: 10, searchable: true }, fields: ["title", "limit", "searchable"] },
  form: { label: "Record form", category: "data", defaults: { title: "New record", submitLabel: "Submit" }, fields: ["title", "submitLabel"] },
  stats: { label: "Record counter", category: "data", defaults: { label: "Total records" }, fields: ["label"] },
  alert: { label: "Alert", category: "custom", defaults: { text: "Important information", tone: "info" }, fields: ["text", "tone"] },
  embed: { label: "Embed (iframe)", category: "custom", defaults: { url: "", height: 320 }, fields: ["url", "height"] },
};

export function createWidget(type: WidgetType): Widget {
  return { id: `w-${crypto.randomUUID().slice(0, 8)}`, type, props: { ...WIDGETS[type].defaults } };
}

export type PageTemplate = { id: string; name: string; description: string; widgets: Widget[] };

export const TEMPLATES: PageTemplate[] = [
  {
    id: "blank",
    name: "Blank",
    description: "Start from an empty canvas.",
    widgets: [],
  },
  {
    id: "crm-dashboard",
    name: "CRM dashboard",
    description: "Title, record counter, list and quick form.",
    widgets: [
      createWidget("heading"),
      createWidget("stats"),
      createWidget("container"),
      createWidget("list"),
      createWidget("form"),
    ].map((widget, index) => {
      if (index === 0) return { ...widget, props: { text: "CRM overview", level: 1 } };
      if (index === 2) return { ...widget, children: [createWidget("stats"), createWidget("stats")] };
      return widget;
    }),
  },
  {
    id: "landing",
    name: "Landing page",
    description: "Heading, copy, image and call to action.",
    widgets: [
      { ...createWidget("heading"), props: { text: "Welcome", level: 1 } },
      { ...createWidget("text"), props: { text: "A short introduction to your product or service." } },
      createWidget("image"),
      { ...createWidget("button"), props: { label: "Get started", href: "#" } },
    ],
  },
  {
    id: "form",
    name: "Simple form",
    description: "Title and a record form.",
    widgets: [
      { ...createWidget("heading"), props: { text: "Contact us", level: 1 } },
      createWidget("form"),
    ],
  },
];

export function cloneTemplate(template: PageTemplate): Widget[] {
  return JSON.parse(JSON.stringify(template.widgets)) as Widget[];
}
