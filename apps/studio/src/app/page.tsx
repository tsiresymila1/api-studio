"use client";

import { useCallback, useState } from "react";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
} from "@xyflow/react";
import { Braces, CirclePlay, CloudUpload, Plus, Workflow } from "lucide-react";

const initialNodes: Node[] = [
  {
    id: "trigger",
    type: "input",
    position: { x: 80, y: 150 },
    data: { label: "HTTP Trigger" },
    className: "flow-node trigger-node",
  },
  {
    id: "validate",
    position: { x: 350, y: 150 },
    data: { label: "Validate Input" },
    className: "flow-node",
  },
  {
    id: "response",
    type: "output",
    position: { x: 640, y: 150 },
    data: { label: "HTTP Response" },
    className: "flow-node response-node",
  },
];

const initialEdges: Edge[] = [
  { id: "e-trigger-validate", source: "trigger", target: "validate", animated: true },
  { id: "e-validate-response", source: "validate", target: "response", animated: true },
];

export default function StudioPage() {
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const [notice, setNotice] = useState("Draft workflow");

  const onConnect = useCallback(
    (connection: Connection) => setEdges((current) => addEdge(connection, current)),
    [setEdges],
  );

  const addNode = () => {
    const id = `node-${crypto.randomUUID().slice(0, 8)}`;
    const newNode: Node = {
      id,
      position: { x: 170 + Math.random() * 420, y: 80 + Math.random() * 300 },
      data: { label: "New Step" },
      className: "flow-node",
    };
    setNodes((current) => [...current, newNode]);
    setNotice("Added a node — connect it to your workflow");
  };

  return (
    <main className="studio-shell">
      <header className="topbar">
        <div className="brand"><div className="brand-mark"><Workflow size={20} /></div><span>API Studio</span></div>
        <div className="project-name"><span className="status-dot" /> Untitled API <span className="muted">/</span> <span className="muted">Workflow</span></div>
        <div className="top-actions">
          <button className="button button-quiet" onClick={() => setNotice("Test runner is not connected yet") }><CirclePlay size={16} /> Test API</button>
          <button className="button button-primary" onClick={() => setNotice("Publish pipeline is not connected yet") }><CloudUpload size={16} /> Publish</button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-heading">BUILD</div>
          <button className="side-item active"><Workflow size={17} /> Workflow</button>
          <button className="side-item"><Braces size={17} /> API Schema</button>
          <div className="sidebar-divider" />
          <div className="sidebar-heading">WORKFLOW NODES</div>
          <button className="node-library" onClick={addNode}><span className="library-icon">↗</span><span><strong>HTTP Trigger</strong><small>Start an API request</small></span><Plus size={15} /></button>
          <button className="node-library" onClick={addNode}><span className="library-icon">✓</span><span><strong>Validate</strong><small>Check request data</small></span><Plus size={15} /></button>
          <button className="node-library" onClick={addNode}><span className="library-icon">ƒ</span><span><strong>Transform</strong><small>Map and transform data</small></span><Plus size={15} /></button>
          <button className="node-library" onClick={addNode}><span className="library-icon">▤</span><span><strong>Database</strong><small>Run a query</small></span><Plus size={15} /></button>
          <button className="node-library" onClick={addNode}><span className="library-icon">⇢</span><span><strong>HTTP Request</strong><small>Call an external API</small></span><Plus size={15} /></button>
          <button className="node-library" onClick={addNode}><span className="library-icon">↙</span><span><strong>HTTP Response</strong><small>Return API response</small></span><Plus size={15} /></button>
          <div className="sidebar-footer"><span className="status-dot" /> Local draft <span className="muted">·</span> Not published</div>
        </aside>

        <section className="canvas-area">
          <div className="canvas-toolbar"><div><span className="eyebrow">ENDPOINT</span><strong>GET /hello</strong></div><div className="canvas-toolbar-right"><span className="zoom-label">Drag nodes · Connect handles</span><button className="button button-small" onClick={addNode}><Plus size={15} /> Add node</button></div></div>
          <div className="canvas">
            <ReactFlow nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} fitView fitViewOptions={{ padding: 0.2 }}>
              <Background gap={22} size={1} />
              <MiniMap pannable zoomable />
              <Controls />
            </ReactFlow>
          </div>
          <div className="canvas-status"><span>{notice}</span><span>{nodes.length} nodes <span className="muted">·</span> {edges.length} connections</span></div>
        </section>
      </div>
    </main>
  );
}
