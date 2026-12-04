import mqtt, { type MqttClient } from 'mqtt';
import type { Ctx } from '../context.js';
import { bus, type BusEvent } from '../bus.js';
import { BRAND } from '../../shared/brand.js';
import { createCommands } from './commands.js';
import { VERSION } from '../routes/admin.js';

/**
 * Publishes every device to MQTT with Home Assistant discovery, and accepts commands back.
 *
 * Topics (base = MQTT_BASE_TOPIC, default "kioskhub"):
 *   <base>/status                        online | offline (server, retained, LWT)
 *   <base>/devices/<id>/state            JSON telemetry (retained)
 *   <base>/devices/<id>/availability     online | offline (retained)
 *   <base>/devices/<id>/cmd/<name>       commands from HA (reload, screen, brightness, url, ...)
 *   <base>/devices/<id>/command          any command as JSON {"type": "...", "params": {...}}
 */

interface DeviceRow {
  kind?: string;
  id: string;
  name: string;
  telemetry: any;
  info: any;
  last_seen_at: Date | null;
  online: boolean;
}

type Entity = { component: string; object: string; config: Record<string, unknown> };

const BUTTONS: [string, string, string][] = [
  ['reload', 'Reload', 'mdi:reload'],
  ['screenshot', 'Take screenshot', 'mdi:camera'],
  ['wake', 'Wake', 'mdi:gesture-tap'],
  ['clear_cache', 'Clear web cache', 'mdi:broom'],
  ['reboot', 'Reboot', 'mdi:restart'],
];

export class MqttBridge {
  private client: MqttClient | null = null;
  private connected = false;
  private lastError: string | null = null;
  private lastOnline = new Map<string, boolean>();
  private pending = new Map<string, NodeJS.Timeout>();
  private timer: NodeJS.Timeout | null = null;
  private onBus = (e: BusEvent) => {
    if (e.type === 'device') this.schedulePublish(e.id);
    if (e.type === 'device_removed') void this.removeDevice(e.id);
  };

  constructor(private ctx: Ctx) {}

  get base() {
    return this.ctx.cfg.mqtt.baseTopic.replace(/\/+$/, '');
  }

  status() {
    return {
      enabled: true,
      connected: this.connected,
      url: redactUrl(this.ctx.cfg.mqtt.url ?? ''),
      error: this.lastError,
    };
  }

  start() {
    const m = this.ctx.cfg.mqtt;
    if (!m.url) return;
    this.client = mqtt.connect(m.url, {
      username: m.username,
      password: m.password,
      clientId: `${BRAND.slug}-${Math.random().toString(16).slice(2, 10)}`,
      reconnectPeriod: 5000,
      will: { topic: `${this.base}/status`, payload: Buffer.from('offline'), retain: true, qos: 1 },
    });
    this.client.on('connect', () => {
      this.connected = true;
      this.lastError = null;
      this.ctx.log.info('MQTT connected');
      this.client!.publish(`${this.base}/status`, 'online', { retain: true, qos: 1 });
      this.client!.subscribe([
        `${this.base}/devices/+/cmd/+`,
        `${this.base}/devices/+/command`,
        `${this.ctx.cfg.mqtt.discoveryPrefix}/status`,
      ]);
      void this.publishAll();
    });
    this.client.on('close', () => (this.connected = false));
    this.client.on('error', (e) => {
      this.lastError = e.message;
      this.ctx.log.warn({ err: e.message }, 'MQTT error');
    });
    this.client.on('message', (topic, payload) => void this.onMessage(topic, payload.toString()));
    bus.on('event', this.onBus);
    // Online -> offline transitions do not come with a heartbeat: check them on a timer.
    this.timer = setInterval(() => void this.checkAvailability(), 15000);
  }

  async stop() {
    bus.off('event', this.onBus);
    if (this.timer) clearInterval(this.timer);
    if (this.client) {
      if (this.connected) this.client.publish(`${this.base}/status`, 'offline', { retain: true, qos: 1 });
      await this.client.endAsync().catch(() => {});
    }
  }

  private async devices(id?: string): Promise<DeviceRow[]> {
    const { rows } = await this.ctx.db.query<DeviceRow>(
      `SELECT id, name, kind, telemetry, info, last_seen_at,
              (last_seen_at IS NOT NULL AND last_seen_at > now() - make_interval(secs => $1)) AS online
         FROM devices ${id ? 'WHERE id = $2' : ''}`,
      id ? [this.ctx.cfg.offlineAfterSeconds, id] : [this.ctx.cfg.offlineAfterSeconds],
    );
    return rows;
  }

  private async publishAll() {
    for (const d of await this.devices()) {
      this.publishDiscovery(d);
      this.publishState(d);
    }
  }

  private schedulePublish(id: string) {
    if (!this.connected || this.pending.has(id)) return;
    this.pending.set(
      id,
      setTimeout(async () => {
        this.pending.delete(id);
        const [d] = await this.devices(id);
        if (!d) return;
        if (!this.lastOnline.has(id)) this.publishDiscovery(d);
        this.publishState(d);
      }, 1000),
    );
  }

  private async checkAvailability() {
    if (!this.connected) return;
    for (const d of await this.devices()) {
      if (this.lastOnline.get(d.id) !== d.online) this.publishState(d);
    }
  }

  private topic(id: string, suffix: string) {
    return `${this.base}/devices/${id}/${suffix}`;
  }

  entities(d: DeviceRow): Entity[] {
    const stateTopic = this.topic(d.id, 'state');
    const s = (object: string, name: string, extra: Record<string, unknown>): Entity => ({
      component: 'sensor',
      object,
      config: { name, state_topic: stateTopic, value_template: `{{ value_json.${object} }}`, ...extra },
    });
    const list: Entity[] = [
      s('battery', 'Battery', {
        device_class: 'battery',
        unit_of_measurement: '%',
        state_class: 'measurement',
      }),
      s('wifi_signal', 'Wi-Fi signal', {
        device_class: 'signal_strength',
        unit_of_measurement: 'dBm',
        state_class: 'measurement',
        entity_category: 'diagnostic',
      }),
      s('free_storage', 'Free storage', {
        device_class: 'data_size',
        unit_of_measurement: 'MB',
        entity_category: 'diagnostic',
      }),
      s('free_memory', 'Free memory', {
        device_class: 'data_size',
        unit_of_measurement: 'MB',
        entity_category: 'diagnostic',
      }),
      s('uptime', 'Uptime', {
        device_class: 'duration',
        unit_of_measurement: 's',
        entity_category: 'diagnostic',
      }),
      s('last_seen', 'Last seen', { device_class: 'timestamp', entity_category: 'diagnostic' }),
      s('current_url', 'Current URL', { icon: 'mdi:web' }),
      s('ip_address', 'IP address', { entity_category: 'diagnostic', icon: 'mdi:ip-network' }),
      s('app_version', 'App version', { entity_category: 'diagnostic', icon: 'mdi:application' }),
      {
        component: 'binary_sensor',
        object: 'online',
        config: {
          name: 'Online',
          device_class: 'connectivity',
          state_topic: stateTopic,
          value_template: "{{ 'ON' if value_json.online else 'OFF' }}",
          // Only the server's availability, so "offline" is visible instead of "unavailable".
          availability: [{ topic: `${this.base}/status` }],
        },
      },
      {
        component: 'binary_sensor',
        object: 'charging',
        config: {
          name: 'Charging',
          device_class: 'battery_charging',
          state_topic: stateTopic,
          value_template: "{{ 'ON' if value_json.charging else 'OFF' }}",
        },
      },
      {
        component: 'switch',
        object: 'screen',
        config: {
          name: 'Screen',
          icon: 'mdi:tablet',
          state_topic: stateTopic,
          value_template: "{{ 'ON' if value_json.screen_on else 'OFF' }}",
          command_topic: this.topic(d.id, 'cmd/screen'),
        },
      },
      {
        component: 'switch',
        object: 'kiosk_lock',
        config: {
          name: 'Kiosk lock',
          icon: 'mdi:lock',
          state_topic: stateTopic,
          value_template: "{{ 'ON' if value_json.kiosk_mode else 'OFF' }}",
          command_topic: this.topic(d.id, 'cmd/kiosk'),
        },
      },
      {
        component: 'number',
        object: 'brightness',
        config: {
          name: 'Brightness',
          icon: 'mdi:brightness-6',
          min: 0,
          max: 100,
          step: 1,
          unit_of_measurement: '%',
          state_topic: stateTopic,
          value_template: '{{ value_json.brightness }}',
          command_topic: this.topic(d.id, 'cmd/brightness'),
        },
      },
      {
        component: 'number',
        object: 'volume',
        config: {
          name: 'Volume',
          icon: 'mdi:volume-high',
          min: 0,
          max: 100,
          step: 1,
          unit_of_measurement: '%',
          mode: 'slider',
          command_topic: this.topic(d.id, 'cmd/volume'),
          optimistic: true,
        },
      },
      {
        component: 'text',
        object: 'url',
        config: {
          name: 'URL',
          icon: 'mdi:web',
          max: 255,
          state_topic: stateTopic,
          value_template: '{{ value_json.current_url }}',
          command_topic: this.topic(d.id, 'cmd/url'),
        },
      },
      ...BUTTONS.map(([obj, name, icon]) => ({
        component: 'button',
        object: obj,
        config: { name, icon, command_topic: this.topic(d.id, `cmd/${obj}`), payload_press: 'PRESS' },
      })),
    ];
    // A ShellyElevate panel reports room sensors instead of a battery, and takes fewer commands.
    if (d.kind === 'shelly') {
      const keep = ['last_seen', 'app_version', 'online', 'screen', 'brightness', 'volume', 'url'];
      const shared = list.filter(
        (e) =>
          keep.includes(e.object) || (e.component === 'button' && ['reload', 'reboot'].includes(e.object)),
      );
      // Volume and URL are not reported back by a panel.
      for (const e of shared)
        if (e.object === 'url') {
          delete e.config.state_topic;
          delete e.config.value_template;
        }
      list.splice(
        0,
        list.length,
        s('temperature', 'Temperature', {
          device_class: 'temperature',
          unit_of_measurement: '°C',
          state_class: 'measurement',
        }),
        s('humidity', 'Humidity', {
          device_class: 'humidity',
          unit_of_measurement: '%',
          state_class: 'measurement',
        }),
        s('illuminance', 'Illuminance', {
          device_class: 'illuminance',
          unit_of_measurement: 'lx',
          state_class: 'measurement',
        }),
        {
          component: 'binary_sensor',
          object: 'relay',
          config: {
            name: 'Relay',
            device_class: 'power',
            state_topic: stateTopic,
            value_template: "{{ 'ON' if value_json.relay else 'OFF' }}",
          },
        },
        {
          component: 'text',
          object: 'message',
          config: {
            name: 'Message',
            icon: 'mdi:message-text',
            max: 255,
            command_topic: this.topic(d.id, 'cmd/message'),
          },
        },
        ...shared,
      );
    }
    const sys = d.telemetry?.system ?? {};
    const device = {
      identifiers: [`${BRAND.slug}_${d.id}`],
      name: d.name,
      manufacturer: sys.manufacturer || d.info?.manufacturer || undefined,
      model: sys.model || d.info?.model || undefined,
      sw_version: sys.app_version || d.info?.app_version || undefined,
      configuration_url: `${this.ctx.cfg.publicUrl}/devices/${d.id}`,
    };
    for (const e of list) {
      e.config = {
        availability: [{ topic: `${this.base}/status` }, { topic: this.topic(d.id, 'availability') }],
        availability_mode: 'all',
        ...e.config,
        unique_id: `${BRAND.slug}_${d.id}_${e.object}`,
        object_id: `${BRAND.slug}_${d.name}_${e.object}`.toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
        device,
        origin: { name: BRAND.name, sw_version: VERSION },
      };
    }
    return list;
  }

  private discoveryTopic(id: string, e: Pick<Entity, 'component' | 'object'>) {
    return `${this.ctx.cfg.mqtt.discoveryPrefix}/${e.component}/${BRAND.slug}_${id.replace(/-/g, '')}/${e.object}/config`;
  }

  private publishDiscovery(d: DeviceRow) {
    if (!this.client || !this.connected) return;
    for (const e of this.entities(d)) {
      this.client.publish(this.discoveryTopic(d.id, e), JSON.stringify(e.config), { retain: true, qos: 1 });
    }
  }

  static statePayload(d: DeviceRow) {
    const t = d.telemetry ?? {};
    const brightness = typeof t.display?.brightness === 'number' ? t.display.brightness : null;
    return {
      online: d.online,
      battery: t.battery?.level ?? null,
      charging: t.battery?.charging ?? null,
      wifi_signal: t.network?.wifi_signal_dbm ?? null,
      wifi_ssid: t.network?.wifi_ssid ?? null,
      ip_address: t.network?.ip_address ?? null,
      screen_on: t.display?.screen_on ?? null,
      // The app reports 0..100 on the local API; the heartbeat value is normalised either way.
      brightness: brightness === null ? null : Math.round(brightness <= 1 ? brightness * 100 : brightness),
      current_url: t.app?.current_url ?? null,
      kiosk_mode: t.app?.kiosk_mode ?? null,
      app_version: t.system?.app_version ?? null,
      free_storage: t.system?.free_storage_mb ?? null,
      free_memory: t.system?.free_memory_mb ?? null,
      uptime: t.system?.uptime_seconds ?? null,
      last_seen: d.last_seen_at ? new Date(d.last_seen_at).toISOString() : null,
      temperature: t.sensors?.temperature_c ?? null,
      humidity: t.sensors?.humidity ?? null,
      illuminance: t.sensors?.lux ?? null,
      relay: t.sensors?.relay ?? null,
    };
  }

  private publishState(d: DeviceRow) {
    if (!this.client || !this.connected) return;
    this.lastOnline.set(d.id, d.online);
    this.client.publish(this.topic(d.id, 'availability'), d.online ? 'online' : 'offline', {
      retain: true,
      qos: 1,
    });
    this.client.publish(this.topic(d.id, 'state'), JSON.stringify(MqttBridge.statePayload(d)), {
      retain: true,
      qos: 1,
    });
  }

  private async removeDevice(id: string) {
    this.lastOnline.delete(id);
    if (!this.client || !this.connected) return;
    const stub: DeviceRow = { id, name: id, telemetry: {}, info: {}, last_seen_at: null, online: false };
    for (const e of [...this.entities(stub), ...this.entities({ ...stub, kind: 'shelly' })])
      this.client.publish(this.discoveryTopic(id, e), '', { retain: true, qos: 1 });
    for (const s of ['state', 'availability'])
      this.client.publish(this.topic(id, s), '', { retain: true, qos: 1 });
  }

  /** Map an incoming MQTT message to a command. Exported for tests. */
  static parseCommand(
    suffix: string,
    payload: string,
  ): { type: string; params: Record<string, unknown> } | null {
    const p = payload.trim();
    const on = /^(on|1|true)$/i.test(p);
    switch (suffix) {
      case 'screen':
        return { type: on ? 'screen_on' : 'screen_off', params: {} };
      case 'kiosk':
        return { type: on ? 'kiosk_lock' : 'kiosk_unlock', params: {} };
      case 'brightness':
        return { type: 'set_brightness', params: { value: Number(p) } };
      case 'volume':
        return { type: 'set_volume', params: { value: Number(p) } };
      case 'url':
        return { type: 'set_url', params: { url: p } };
      case 'message':
        return { type: 'toast', params: { message: p } };
      default:
        if (BUTTONS.some(([b]) => b === suffix)) return { type: suffix, params: {} };
        return null;
    }
  }

  private async onMessage(topic: string, payload: string) {
    if (topic === `${this.ctx.cfg.mqtt.discoveryPrefix}/status`) {
      if (payload === 'online') await this.publishAll();
      return;
    }
    const rest = topic.slice(`${this.base}/devices/`.length).split('/');
    const id = rest[0];
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;
    let cmd: { type: string; params: Record<string, unknown> } | null = null;
    if (rest[1] === 'command') {
      try {
        const j = JSON.parse(payload);
        if (typeof j?.type === 'string') cmd = { type: j.type, params: j.params ?? {} };
      } catch {
        /* ignore */
      }
    } else if (rest[1] === 'cmd' && rest[2]) {
      cmd = MqttBridge.parseCommand(rest[2], payload);
    }
    if (!cmd) return;
    try {
      await createCommands(this.ctx, [id], cmd.type, cmd.params, { source: 'mqtt', actor: 'MQTT' });
    } catch (e) {
      this.ctx.log.warn({ err: (e as Error).message, type: cmd.type }, 'MQTT command refused');
    }
  }
}

function redactUrl(u: string) {
  return u.replace(/\/\/[^@/]*@/, '//***@');
}
