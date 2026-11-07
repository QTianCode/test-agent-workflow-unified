/** snapshot 树节点 — 设计文档 §5.4，不含 rect */
export interface SnapshotNode {
  ref: string;
  role: string;
  name: string;
  text?: string;
  value?: string;
  children?: SnapshotNode[];
}

/** viewport 尺寸 */
export interface Viewport {
  width: number;
  height: number;
}

/**
 * snapshot 结果 — 设计文档 §5.4
 * 每 page 只保留最新 snapshot；新 snapshot 使旧 ref 表失效（§5.2）。
 * 不返回 pageRevision（已删除）。
 */
export interface Snapshot {
  snapshotId: string;
  pageId: string;
  url: string;
  title: string;
  viewport: Viewport;
  tree: SnapshotNode[];
  frames?: Array<{ selector?: string; name?: string; urlPattern?: string; url: string }>;
}
