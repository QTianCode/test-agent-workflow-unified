export type FlowRunStatus = "created" | "running" | "passed" | "failed" | "blocked" | "cancelled" | "visual_required";
export type FlowTerminalStatus = Exclude<FlowRunStatus, "created" | "running">;

export type FlowRunSnapshot = {
  id: string;
  caseName: string;
  scriptVersion: string;
  status: FlowRunStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
};

export class FlowRunError extends Error {
  readonly code = "INVALID_FLOW_TRANSITION";

  constructor(message: string) {
    super(message);
    this.name = "FlowRunError";
  }
}

export class FlowRun {
  readonly id: string;
  readonly caseName: string;
  readonly scriptVersion: string;
  readonly createdAt: string;
  status: FlowRunStatus = "created";
  startedAt?: string;
  finishedAt?: string;

  constructor(options: { id: string; caseName: string; scriptVersion: string; createdAt?: string }) {
    this.id = options.id;
    this.caseName = options.caseName;
    this.scriptVersion = options.scriptVersion;
    this.createdAt = options.createdAt ?? new Date().toISOString();
  }

  start(at = new Date().toISOString()): void {
    if (this.status !== "created") throw new FlowRunError(`cannot start flow in status '${this.status}'`);
    this.status = "running";
    this.startedAt = at;
  }

  finish(status: FlowTerminalStatus, at = new Date().toISOString()): void {
    if (this.status !== "running") throw new FlowRunError(`cannot finish flow in status '${this.status}'`);
    this.status = status;
    this.finishedAt = at;
  }

  snapshot(): FlowRunSnapshot {
    return {
      id: this.id,
      caseName: this.caseName,
      scriptVersion: this.scriptVersion,
      status: this.status,
      createdAt: this.createdAt,
      ...(this.startedAt === undefined ? {} : { startedAt: this.startedAt }),
      ...(this.finishedAt === undefined ? {} : { finishedAt: this.finishedAt }),
    };
  }
}
