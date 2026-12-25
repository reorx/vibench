/** Bun puts the text of the script into the bundle: `import text from './x.jxa' with { type: 'text' }`. */
declare module '*.jxa' {
  const text: string;
  export default text;
}
