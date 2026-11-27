import { describe, expect, it } from 'vitest';
import { CANONICAL_STATUSES } from '@mca/shared';
import {
  canTransitionStatus,
  evaluateStatusTransition,
  isTerminalStatus,
} from '../trackingTransition';

describe('Canonical Status Transition Guard', () => {
  it('recognizes exact 4 terminal statuses', () => {
    const terminals = CANONICAL_STATUSES.filter((s) => isTerminalStatus(s));
    expect(terminals).toEqual([
      'DELIVERED',
      'RTO_DELIVERED_TO_VENDOR',
      'CANCELLED',
      'LOST_OR_DAMAGED',
    ]);
  });

  it('allows valid forward, NDR, and RTO lifecycle transitions', () => {
    expect(evaluateStatusTransition('BOOKED', 'LABEL_GENERATED')).toEqual({
      shouldUpdateShipmentStatus: true,
      nextStatus: 'LABEL_GENERATED',
      reason: 'VALID_TRANSITION',
    });

    expect(evaluateStatusTransition('LABEL_GENERATED', 'RECEIVED_AT_HUB')).toEqual({
      shouldUpdateShipmentStatus: true,
      nextStatus: 'RECEIVED_AT_HUB',
      reason: 'VALID_TRANSITION',
    });

    expect(evaluateStatusTransition('RECEIVED_AT_HUB', 'HANDED_OVER_TO_CARRIER')).toEqual({
      shouldUpdateShipmentStatus: true,
      nextStatus: 'HANDED_OVER_TO_CARRIER',
      reason: 'VALID_TRANSITION',
    });

    expect(evaluateStatusTransition('OUT_FOR_DELIVERY', 'NDR_OPEN')).toEqual({
      shouldUpdateShipmentStatus: true,
      nextStatus: 'NDR_OPEN',
      reason: 'VALID_TRANSITION',
    });

    expect(evaluateStatusTransition('NDR_OPEN', 'RTO_INITIATED')).toEqual({
      shouldUpdateShipmentStatus: true,
      nextStatus: 'RTO_INITIATED',
      reason: 'VALID_TRANSITION',
    });

    expect(evaluateStatusTransition('RTO_IN_TRANSIT', 'RTO_RECEIVED_AT_HUB')).toEqual({
      shouldUpdateShipmentStatus: true,
      nextStatus: 'RTO_RECEIVED_AT_HUB',
      reason: 'VALID_TRANSITION',
    });

    expect(evaluateStatusTransition('RTO_RECEIVED_AT_HUB', 'RTO_DELIVERED_TO_VENDOR')).toEqual({
      shouldUpdateShipmentStatus: true,
      nextStatus: 'RTO_DELIVERED_TO_VENDOR',
      reason: 'VALID_TRANSITION',
    });
  });

  it('never regresses backwards on out-of-order late events', () => {
    expect(evaluateStatusTransition('OUT_FOR_DELIVERY', 'IN_TRANSIT')).toEqual({
      shouldUpdateShipmentStatus: false,
      nextStatus: 'OUT_FOR_DELIVERY',
      reason: 'OUT_OF_ORDER_NO_REGRESSION',
    });

    expect(evaluateStatusTransition('IN_TRANSIT', 'RECEIVED_AT_HUB')).toEqual({
      shouldUpdateShipmentStatus: false,
      nextStatus: 'IN_TRANSIT',
      reason: 'OUT_OF_ORDER_NO_REGRESSION',
    });
  });

  it('locks terminal states against any subsequent transitions', () => {
    for (const terminal of ['DELIVERED', 'CANCELLED', 'RTO_DELIVERED_TO_VENDOR', 'LOST_OR_DAMAGED'] as const) {
      expect(evaluateStatusTransition(terminal, 'IN_TRANSIT')).toEqual({
        shouldUpdateShipmentStatus: false,
        nextStatus: terminal,
        reason: 'TERMINAL_STATE_LOCKED',
      });
      expect(canTransitionStatus(terminal, 'DELIVERED')).toBe(false);
    }
  });

  it('returns SAME_STATUS when incoming matches current status', () => {
    expect(evaluateStatusTransition('IN_TRANSIT', 'IN_TRANSIT')).toEqual({
      shouldUpdateShipmentStatus: false,
      nextStatus: 'IN_TRANSIT',
      reason: 'SAME_STATUS',
    });
  });
});
