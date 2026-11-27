declare module 'bwip-js' {
  export interface RenderOptions {
    bcid: string;
    text: string;
    scale?: number;
    height?: number;
    includetext?: boolean;
    textxalign?: 'offleft' | 'left' | 'center' | 'right' | 'offright' | 'justify';
  }

  const bwipjs: {
    toBuffer(options: RenderOptions): Promise<Buffer>;
  };

  export default bwipjs;
}
