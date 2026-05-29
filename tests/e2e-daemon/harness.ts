export interface DaemonE2EMetrics {
  daemon_processes_started: number;
  daemon_cycles_completed: number;
  daemon_restarts_completed: number;
  daemon_active_issues_loaded: number;
  daemon_history_rows_reconstructed: number;
  daemon_sigterms_handled: number;
  daemon_sigterm_exit_ms: number;
  daemon_writer_lock_collisions: number;
  daemon_duplicate_child_runs: number;
  daemon_log_lines: number;
  daemon_secret_leaks: number;
  daemon_e2e_duration_seconds: number;
}

export function emptyDaemonMetrics(): DaemonE2EMetrics {
  return {
    daemon_processes_started: 0,
    daemon_cycles_completed: 0,
    daemon_restarts_completed: 0,
    daemon_active_issues_loaded: 0,
    daemon_history_rows_reconstructed: 0,
    daemon_sigterms_handled: 0,
    daemon_sigterm_exit_ms: 0,
    daemon_writer_lock_collisions: 0,
    daemon_duplicate_child_runs: 0,
    daemon_log_lines: 0,
    daemon_secret_leaks: 0,
    daemon_e2e_duration_seconds: 0,
  };
}

export function formatDaemonSummary(metrics: DaemonE2EMetrics): string {
  return [
    `daemon_processes_started=${metrics.daemon_processes_started}`,
    `daemon_cycles_completed=${metrics.daemon_cycles_completed}`,
    `daemon_restarts_completed=${metrics.daemon_restarts_completed}`,
    `daemon_active_issues_loaded=${metrics.daemon_active_issues_loaded}`,
    `daemon_history_rows_reconstructed=${metrics.daemon_history_rows_reconstructed}`,
    `daemon_sigterms_handled=${metrics.daemon_sigterms_handled}`,
    `daemon_sigterm_exit_ms=${metrics.daemon_sigterm_exit_ms}`,
    `daemon_writer_lock_collisions=${metrics.daemon_writer_lock_collisions}`,
    `daemon_duplicate_child_runs=${metrics.daemon_duplicate_child_runs}`,
    `daemon_log_lines=${metrics.daemon_log_lines}`,
    `daemon_secret_leaks=${metrics.daemon_secret_leaks}`,
    `daemon_e2e_duration_seconds=${metrics.daemon_e2e_duration_seconds}`,
  ].join(" ");
}

export async function runDaemonSupervisionE2E(): Promise<DaemonE2EMetrics> {
  throw new Error("pending daemon E2E harness implementation");
}
