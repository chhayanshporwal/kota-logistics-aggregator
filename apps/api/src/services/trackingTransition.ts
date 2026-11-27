import type { CanonicalStatus } from '@mca/shared';

export const TERMINAL_STATUSES: ReadonlySet<CanonicalStatus> = new Set<CanonicalStatus>([
  'DELIVERED',
  'CANCELLED',
  'RTO_DELIVERED_TO_VENDOR',
  'LOST_OR_DAMAGED',
]);

const ALLOWED_TRANSITIONS: Record<CanonicalStatus, ReadonlySet<CanonicalStatus>> = {
  BOOKED: new Set([
    'LABEL_GENERATED',
    'PICKUP_SCHEDULED',
    'RECEIVED_AT_HUB',
    'CANCELLED',
    'LOST_OR_DAMAGED',
  ]),
  LABEL_GENERATED: new Set([
    'PICKUP_SCHEDULED',
    'RECEIVED_AT_HUB',
    'HANDED_OVER_TO_CARRIER',
    'IN_TRANSIT',
    'CANCELLED',
    'LOST_OR_DAMAGED',
  ]),
  PICKUP_SCHEDULED: new Set([
    'RECEIVED_AT_HUB',
    'HANDED_OVER_TO_CARRIER',
    'IN_TRANSIT',
    'LOST_OR_DAMAGED',
  ]),
  RECEIVED_AT_HUB: new Set([
    'HANDED_OVER_TO_CARRIER',
    'IN_TRANSIT',
    'RTO_DELIVERED_TO_VENDOR',
    'LOST_OR_DAMAGED',
  ]),
  HANDED_OVER_TO_CARRIER: new Set([
    'IN_TRANSIT',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'NDR_OPEN',
    'RTO_INITIATED',
    'LOST_OR_DAMAGED',
  ]),
  IN_TRANSIT: new Set([
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'NDR_OPEN',
    'RTO_INITIATED',
    'RTO_IN_TRANSIT',
    'LOST_OR_DAMAGED',
  ]),
  OUT_FOR_DELIVERY: new Set([
    'DELIVERED',
    'NDR_OPEN',
    'RTO_INITIATED',
    'LOST_OR_DAMAGED',
  ]),
  NDR_OPEN: new Set([
    'IN_TRANSIT',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'NDR_OPEN',
    'RTO_INITIATED',
    'RTO_RECEIVED_AT_HUB',
    'LOST_OR_DAMAGED',
  ]),
  RTO_INITIATED: new Set([
    'RTO_IN_TRANSIT',
    'RTO_RECEIVED_AT_HUB',
    'RTO_DELIVERED_TO_VENDOR',
    'LOST_OR_DAMAGED',
  ]),
  RTO_IN_TRANSIT: new Set([
    'RTO_RECEIVED_AT_HUB',
    'RTO_DELIVERED_TO_VENDOR',
    'LOST_OR_DAMAGED',
  ]),
  RTO_RECEIVED_AT_HUB: new Set([
    'RTO_DELIVERED_TO_VENDOR',
    'LOST_OR_DAMAGED',
  ]),
  DELIVERED: new Set(),
  RTO_DELIVERED_TO_VENDOR: new Set(),
  CANCELLED: new Set(),
  LOST_OR_DAMAGED: new Set(),
};

export interface StatusEvaluationResult {
  shouldUpdateShipmentStatus: boolean;
  nextStatus: CanonicalStatus;
  reason: 'SAME_STATUS' | 'TERMINAL_STATE_LOCKED' | 'VALID_TRANSITION' | 'OUT_OF_ORDER_NO_REGRESSION';
}

export function isTerminalStatus(status: CanonicalStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

/**
 * Evaluates whether an incoming carrier/hub status should advance `Shipment.canonicalStatus`.
 * Late intermediate events do NOT regress `Shipment.canonicalStatus` or leave terminal states,
 * while callers still persist the `TrackingEvent` row for full timeline accuracy.
 */
export function evaluateStatusTransition(
  current: CanonicalStatus,
  incoming: CanonicalStatus,
): StatusEvaluationResult {
  if (current === incoming) {
    return {
      shouldUpdateShipmentStatus: false,
      nextStatus: current,
      reason: 'SAME_STATUS',
    };
  }

  if (TERMINAL_STATUSES.has(current)) {
    return {
      shouldUpdateShipmentStatus: false,
      nextStatus: current,
      reason: 'TERMINAL_STATE_LOCKED',
    };
  }

  if (ALLOWED_TRANSITIONS[current].has(incoming)) {
    return {
      shouldUpdateShipmentStatus: true,
      nextStatus: incoming,
      reason: 'VALID_TRANSITION',
    };
  }

  return {
    shouldUpdateShipmentStatus: false,
    nextStatus: current,
    reason: 'OUT_OF_ORDER_NO_REGRESSION',
  };
}

/** Strict check for explicit operator/API state transitions (throws on invalid transition). */
export function canTransitionStatus(current: CanonicalStatus, target: CanonicalStatus): boolean {
  if (TERMINAL_STATUSES.has(current)) return false;
  return ALLOWED_TRANSITIONS[current].has(target);
}
