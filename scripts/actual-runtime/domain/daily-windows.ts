import assert from 'node:assert/strict';
import type { DailyState, DailyWindows } from '../../actual-daily-policy.mjs';

function dateOK(date: string): boolean {
  return typeof date === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && !Number.isNaN(Date.parse(date))
    && new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) === date;
}

function plus(date: string, days: number): string {
  assert(dateOK(date), 'Invalid checkpoint date');
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);
}

export function nextWindows(today: string, state: DailyState): DailyWindows {
  const yesterday = plus(today, -1);
  const dailyFrom = plus(state.dailyThrough, 1);
  const historicalFrom = plus(state.backfillThrough, 1);
  const historicalTo = [plus(state.dailyStart, -1), yesterday, plus(historicalFrom, 6)].sort()[0];

  return {
    daily: dailyFrom <= yesterday ? { from: dailyFrom, to: yesterday } : null,
    backfill: historicalFrom <= historicalTo ? { from: historicalFrom, to: historicalTo } : null,
  };
}
