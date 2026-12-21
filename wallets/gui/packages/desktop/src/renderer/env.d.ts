/** Images imported by the renderer are emitted as files by Vite (see electron.vite.config.ts). */
declare module '*.png' {
  const url: string;
  export default url;
}
declare module '*.css';
declare module '*?raw' {
  const text: string;
  export default text;
}
