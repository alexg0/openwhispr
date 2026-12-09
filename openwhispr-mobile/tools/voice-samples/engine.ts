import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

interface Pending {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
}

/** The Swift process that runs the app's speech library and Apple's model on this Mac. */
export class Engine {
  private process: ChildProcessWithoutNullStreams;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = '';
  private failure: Error | null = null;

  constructor(binary: string, args: string[] = []) {
    this.process = spawn(binary, args);
    this.process.stdout.setEncoding('utf8');
    this.process.stdout.on('data', (chunk: string) => this.read(chunk));
    this.process.stderr.resume();
    this.process.on('error', (error) => this.fail(error));
    this.process.stdin.on('error', (error) => this.fail(error));
    this.process.on('exit', (code) => this.fail(new Error(`engine exited ${code}`)));
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const { reject } of this.pending.values()) reject(this.failure);
    this.pending.clear();
  }

  request<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.process.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  }

  close(): void {
    this.process.stdin.end();
  }

  private read(chunk: string): void {
    const lines = (this.buffer + chunk).split('\n');
    this.buffer = lines.pop() ?? '';
    // Libraries print to stdout too; only marked lines are replies.
    for (const line of lines.filter((l) => l.startsWith('@@'))) {
      const reply = JSON.parse(line.slice(2));
      const waiting = this.pending.get(reply.id);
      this.pending.delete(reply.id);
      if (reply.error) {
        waiting?.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
      } else waiting?.resolve(reply.result);
    }
  }
}
