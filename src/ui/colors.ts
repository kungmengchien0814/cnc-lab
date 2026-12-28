/** 工序顏色；紅色保留給警示 */
export const OP_COLORS = ['#2f7fb8', '#d98a2b', '#2a9d8f', '#8a63b8', '#8a9a2b', '#c2628f', '#5f7f95', '#a9743c'];
export const opColor = (op: number) => (op > 0 ? OP_COLORS[(op - 1) % OP_COLORS.length]! : '#8a949c');
