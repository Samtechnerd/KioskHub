import { EventEmitter } from 'node:events';

export type BusEvent =
  | { type: 'device'; id: string }
  | { type: 'device_removed'; id: string }
  | { type: 'agent_paired'; id: string }
  | { type: 'command'; id: string; deviceId: string }
  | { type: 'screenshot'; deviceId: string }
  | { type: 'alert' }
  | { type: 'activity' };

class Bus extends EventEmitter {
  publish(e: BusEvent) {
    this.emit('event', e);
  }
}
export const bus = new Bus();
bus.setMaxListeners(1000);
