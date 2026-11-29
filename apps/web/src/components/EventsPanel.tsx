"use client";

import { useState } from "react";
import { Activity, CirclePause, CirclePlay, Eraser } from "lucide-react";
import type { StudioEvent } from "@/lib/types.ts";
import { Empty, Notice, Panel } from "./ui.tsx";

export function EventsPanel({
  events,
  connected,
  error,
  onStart,
  onStop,
}: {
  events: StudioEvent[];
  connected: boolean;
  error: string;
  onStart: () => void;
  onStop: () => void;
}) {
  const [cleared, setCleared] = useState<string[]>([]);
  const visible = events.filter((event) => !cleared.includes(event.id));

  return (
    <Panel
      title="Live events"
      icon={<Activity size={15} />}
      actions={
        <div className="panel-actions">
          <button
            className="button button-small"
            onClick={() => (connected ? onStop() : onStart())}
          >
            {connected ? <CirclePause size={13} /> : <CirclePlay size={13} />}
            {connected ? "Stop" : "Listen"}
          </button>
          <button
            className="button button-small"
            onClick={() => setCleared(events.map((event) => event.id))}
            title="Clear the current feed"
          >
            <Eraser size={13} /> Clear
          </button>
        </div>
      }
    >
      <div className={`stream-state ${connected ? "stream-on" : ""}`}>
        <span className="status-dot" /> {connected ? "Connected to /events" : "Stream stopped"}
      </div>
      <Notice tone="error">{error}</Notice>
      {visible.length === 0 ? (
        <Empty>No events yet. Start listening, then publish or execute an API.</Empty>
      ) : (
        <ul className="event-list">
          {[...visible].reverse().map((event) => (
            <li key={event.id}>
              <div className="event-top">
                <span className="event-type">{event.type}</span>
                <time>{new Date(event.at).toLocaleTimeString()}</time>
              </div>
              <div className="event-meta">
                <code>{event.apiId}</code>
                {typeof event.status === "number" ? <span className="badge">HTTP {event.status}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
