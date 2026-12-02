import { Cron } from 'croner';
import type { Ctx } from '../context.js';
import { createCommands } from './commands.js';

export interface ScheduleRow {
  id: number;
  name: string;
  cron: string;
  timezone: string;
  target_type: 'device' | 'group' | 'all';
  target_id: string | null;
  action: string;
  params: Record<string, unknown>;
  enabled: boolean;
}

/** Throws if the cron expression or time zone is invalid; returns the next run. */
export function validateCron(expr: string, timezone: string): Date | null {
  const c = new Cron(expr, { timezone, paused: true });
  const next = c.nextRun();
  c.stop();
  return next;
}

export class Scheduler {
  private jobs = new Map<number, Cron>();
  constructor(private ctx: Ctx) {}

  async reload(): Promise<void> {
    for (const j of this.jobs.values()) j.stop();
    this.jobs.clear();
    const { rows } = await this.ctx.db.query<ScheduleRow>('SELECT * FROM schedules WHERE enabled');
    for (const s of rows) {
      try {
        this.jobs.set(
          s.id,
          new Cron(s.cron, { timezone: s.timezone, protect: true }, () => {
            void this.run(s.id);
          }),
        );
      } catch (e) {
        this.ctx.log.warn({ schedule: s.name, err: (e as Error).message }, 'invalid schedule skipped');
      }
    }
  }

  nextRun(id: number): Date | null {
    return this.jobs.get(id)?.nextRun() ?? null;
  }

  async run(id: number): Promise<string> {
    const s = (await this.ctx.db.query<ScheduleRow>('SELECT * FROM schedules WHERE id = $1', [id])).rows[0];
    if (!s) return 'missing';
    let result: string;
    try {
      let ids: string[] = [];
      if (s.target_type === 'all') {
        ids = (await this.ctx.db.query('SELECT id FROM devices WHERE NOT force_unenroll')).rows.map(
          (r) => r.id,
        );
      } else if (s.target_type === 'group') {
        ids = (
          await this.ctx.db.query('SELECT id FROM devices WHERE group_id = $1 AND NOT force_unenroll', [
            Number(s.target_id),
          ])
        ).rows.map((r) => r.id);
      } else if (s.target_id) {
        ids = [s.target_id];
      }
      if (ids.length === 0) result = 'no devices';
      else {
        const created = await createCommands(this.ctx, ids, s.action, s.params, {
          source: 'schedule',
          actor: `schedule "${s.name}"`,
        });
        result = `sent to ${created.length} device(s)`;
      }
    } catch (e) {
      result = `error: ${(e as Error).message}`;
    }
    await this.ctx.db.query('UPDATE schedules SET last_run_at = now(), last_result = $2 WHERE id = $1', [
      id,
      result,
    ]);
    return result;
  }

  stop() {
    for (const j of this.jobs.values()) j.stop();
    this.jobs.clear();
  }
}
