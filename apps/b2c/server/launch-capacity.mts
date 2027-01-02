// One policy for the inert project request, the initial readback and the
// rehearsal-only metadata gate checked before connecting and before replay.
export const quotas = Object.freeze({
  active_time_seconds: 36000, compute_time_seconds: 9000,
  written_data_bytes: 1000000000, data_transfer_bytes: 500000000, logical_size_bytes: 256000000,
});
export const endpointDefaults = Object.freeze({
  autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 0.25, suspend_timeout_seconds: 300,
});

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function matchesQuota(value: unknown) {
  return record(value) && Object.entries(quotas).every(([key, amount]) => value[key] === amount);
}
export function fixed(value: unknown) {
  return record(value) && value.autoscaling_limit_min_cu === endpointDefaults.autoscaling_limit_min_cu &&
    value.autoscaling_limit_max_cu === endpointDefaults.autoscaling_limit_max_cu &&
    (value.suspend_timeout_seconds === 0 || value.suspend_timeout_seconds === endpointDefaults.suspend_timeout_seconds);
}
export function singleWriter(value: unknown) {
  if (!record(value) || !fixed(value) || value.type !== "read_write") return false;
  const group = value.group;
  return record(group) && record(group.size) && group.size.min === 1 && group.size.max === 1 &&
    group.allow_readable_secondaries === false && Array.isArray(group.computes) &&
    group.computes.length === 1 && group.computes[0]?.role === "read_write";
}
