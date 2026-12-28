// Agent Companion's drawing: a prompt, the line to type on, and a star.

/** In a 24 by 24 frame, for icons. */
export const PROMPT = "M3.3,6.3 L4.7,4.9 L11.8,12 L4.7,19.1 L3.3,17.7 L9,12 Z";
export const LINE = "M12,17.5 h8 v2 h-8 z";
export const STAR = "M17.5,3 L18.6,6.4 L22,7.5 L18.6,8.6 L17.5,12 L16.4,8.6 L13,7.5 L16.4,6.4 Z";
export const BACKGROUND = "#151A2D";

/** The same in bold, for small sizes. It fills the frame of T3's wordmark, so it can stand in for it. */
export const MARK_FRAME = { x: 15.5309, y: 37, width: 94.3941, height: 56.96 };
export const MARK_PARTS = [
  "M15.53 45.5L24.03 37L52.51 65.48L24.03 93.96L15.53 85.46L35.51 65.48Z",
  "M57.5 83H109.92V93.96H57.5Z",
  "M83.7 37C86.23 47.47 92.73 53.97 103.2 56.5C92.73 59.03 86.23 65.53 83.7 76C81.17 65.53 74.67 59.03 64.2 56.5C74.67 53.97 81.17 47.47 83.7 37Z",
];
export const MARK = MARK_PARTS.join("");
