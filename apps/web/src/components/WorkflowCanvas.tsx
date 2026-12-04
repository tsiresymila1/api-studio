"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type NodeProps,
  type OnEdgesChange,
  type OnNodesChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  Braces,
  ChevronDown,
  Copy,
  Crosshair,
  Database,
  Globe2,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  Workflow,
  Zap,
} from "lucide-react";
import { getNodeDefinition } from "api-ir";
import type { WorkflowNodeType } from "api-ir";
import { checkConnection, NODE_TYPES, STUDIO_NODE_TYPE, type StudioNode } from "@/lib/ir.ts";

const NODE_ICONS: Record<WorkflowNodeType, typeof Zap> = {
  "http-trigger": Zap,
  validate: ShieldCheck,
  transform: Braces,
  "database-query": Database,
  "http-request": Globe2,
  "http-response": Send,
  code: Braces,
};

function StudioNodeView({ data, selected }: NodeProps<StudioNode>) {
  const definition = getNodeDefinition(data.nodeType);
  const Icon = NODE_ICONS[data.nodeType] ?? Workflow;
  const inputs = definition?.inputs ?? [];
  const outputs = definition?.outputs ?? [];
  return (
    <div className={`flow-node node-${data.nodeType} ${selected ? "selected" : ""}`}>
      {inputs.map((port, index) => (
        <Handle
          key={`in-${port}`}
          id={port}
          type="target"
          position={Position.Left}
          style={{ top: `${26 + index * 20}px` }}
        />
      ))}
      <div className="flow-node-head">
        <Icon size={14} />
        <strong>{data.label}</strong>
      </div>
      <small>{definition?.description ?? "Custom node"}</small>
      <div className="flow-node-ports">
        <span>{inputs.join(", ") || "—"}</span>
        <span>{outputs.join(", ") || "end"}</span>
      </div>
      {outputs.map((port, index) => (
        <Handle
          key={`out-${port}`}
          id={port}
          type="source"
          position={Position.Right}
          style={{ top: `${26 + index * 20}px` }}
        />
      ))}
    </div>
  );
}

const nodeTypes = { [STUDIO_NODE_TYPE]: StudioNodeView };

export function WorkflowCanvas({
  nodes,
  edges,
  selectedNodeId,
  focusNodeId,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onReconnect,
  onConnectionRejected,
  onSelectNode,
  onNodeOpen,
  onAddNode,
  onDuplicate,
  onDelete,
}: {
  nodes: StudioNode[];
  edges: Edge[];
  selectedNodeId: string | null;
  focusNodeId: string | null;
  onNodesChange: OnNodesChange<StudioNode>;
  onEdgesChange: OnEdgesChange;
  onConnect: (connection: Connection) => void;
  onReconnect: (oldEdge: Edge, connection: Connection) => void;
  onConnectionRejected: (reason: string) => void;
  onSelectNode: (id: string | null) => void;
  onNodeOpen: (id: string) => void;
  onAddNode: (type: WorkflowNodeType) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const [newType, setNewType] = useState<WorkflowNodeType>("validate");
  const instance = useRef<ReactFlowInstance<StudioNode, Edge> | null>(null);
  const lastFocus = useRef<string | null>(null);

  const isValidConnection = useCallback(
    (connection: Connection | Edge) => checkConnection(connection, nodes, edges).valid,
    [nodes, edges],
  );

  const connect = useCallback(
    (connection: Connection) => {
      const check = checkConnection(connection, nodes, edges);
      if (!check.valid) {
        onConnectionRejected(check.reason ?? "Invalid connection.");
        return;
      }
      onConnect(connection);
    },
    [nodes, edges, onConnect, onConnectionRejected],
  );

  useEffect(() => {
    if (focusNodeId === null) {
      lastFocus.current = null;
      return;
    }
    if (focusNodeId === lastFocus.current || !instance.current) return;
    const node = nodes.find((entry) => entry.id === focusNodeId);
    if (!node) return;
    lastFocus.current = focusNodeId;
    void instance.current.setCenter(node.position.x + 90, node.position.y + 45, {
      zoom: 1.1,
      duration: 400,
    });
  }, [focusNodeId, nodes]);

  return (
    <div className="canvas-area">
      <div className="canvas-toolbar">
        <div>
          <span className="eyebrow">WORKFLOW</span>
          <strong>{nodes.length} nodes · {edges.length} connections</strong>
        </div>
        <div className="canvas-toolbar-right">
          <div className="node-picker">
            <div className="select-wrap">
              <select
                className="select select-compact"
                aria-label="Node type to add"
                value={newType}
                onChange={(event) => setNewType(event.target.value as WorkflowNodeType)}
              >
                {NODE_TYPES.map((type) => (
                  <option key={type} value={type}>{getNodeDefinition(type)?.label ?? type}</option>
                ))}
              </select>
              <ChevronDown size={13} />
            </div>
          </div>
          <button className="button button-small" onClick={() => onAddNode(newType)}>
            <Plus size={14} /> Add node
          </button>
          <button className="button button-small" disabled={!selectedNodeId} onClick={onDuplicate} title="Duplicate selected node">
            <Copy size={14} /> Duplicate
          </button>
          <button className="button button-small button-danger" disabled={!selectedNodeId} onClick={onDelete} title="Delete selected node">
            <Trash2 size={14} /> Delete
          </button>
          <button
            className="button button-small"
            title="Fit workflow to view"
            onClick={() => void instance.current?.fitView({ padding: 0.2, duration: 300 })}
          >
            <Crosshair size={14} /> Fit
          </button>
        </div>
      </div>
      <div className="canvas">
        <ReactFlow<StudioNode, Edge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={connect}
          onReconnect={onReconnect}
          edgesReconnectable
          isValidConnection={isValidConnection}
          onNodeClick={(_event, node) => { onSelectNode(node.id); onNodeOpen(node.id); }}
          onPaneClick={() => onSelectNode(null)}
          onInit={(flow) => { instance.current = flow; }}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          deleteKeyCode={null}
        >
          <Background gap={22} size={1} />
          <MiniMap pannable zoomable />
          <Controls />
        </ReactFlow>
      </div>
      <div className="canvas-status">
        <span>Click a node to configure · drag a connection end to move it · Del to remove · Ctrl+D to duplicate</span>
        <span>{selectedNodeId ? `Selected: ${selectedNodeId}` : "No node selected"}</span>
      </div>
    </div>
  );
}
