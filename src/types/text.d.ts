// Text files imported as strings: Bun's `with { type: "text" }` (the backend) and Vite's `?raw` (the UI mock).
declare module "*.md" {
  const text: string;
  export default text;
}
