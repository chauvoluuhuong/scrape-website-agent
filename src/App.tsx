/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback } from "react";
import { GoogleGenAI } from "@google/genai";
import {
  Search,
  MousePointer2,
  Send,
  Trash2,
  Wand2,
  Globe,
  Loader2,
  Sparkles,
  X,
  Settings as SettingsIcon,
  ChevronRight,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { DEFAULT_SYSTEM_PROMPT, MODELS } from "./constants";

// --- Types ---
interface SelectedElement {
  id: string;
  tag: string;
  text: string;
  selector: string;
  html: string;
  userDescription?: string;
}

interface AgentStep {
  id: string;
  type: "thought" | "action" | "error" | "result";
  content: string;
  timestamp: number;
}

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });

export default function App() {
  const [url, setUrl] = useState("https://news.ycombinator.com");
  const [isLoading, setIsLoading] = useState(false);
  const [htmlContent, setHtmlContent] = useState("");
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedElements, setSelectedElements] = useState<SelectedElement[]>(
    [],
  );
  const [isContextOpen, setIsContextOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [selectedModel, setSelectedModel] = useState("gemini-2.0-flash-001");
  const [isScraping, setIsScraping] = useState(false);
  const [agentSteps, setAgentSteps] = useState<AgentStep[]>([]);
  const [result, setResult] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Listen for signals from the injected script
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === "ELEMENT_SELECTED") {
        const payload = event.data.payload;
        const elementInfo: SelectedElement = {
          id: Math.random().toString(36).substr(2, 9),
          ...payload,
        };
        setSelectedElements((prev) => [...prev, elementInfo]);
      } else if (event.data?.type === "ELEMENT_DESELECTED") {
        const { selector } = event.data.payload;
        setSelectedElements((prev) =>
          prev.filter((el) => el.selector !== selector),
        );
      } else if (event.data?.type === "ACTION_SUCCESS") {
        console.log("Action performed successfully:", event.data.action);
      } else if (event.data?.type === "ACTION_FAILED") {
        setAgentSteps((prev) => [
          ...prev,
          {
            id: Math.random().toString(36),
            type: "error",
            content: `Action failed: ${event.data.error}`,
            timestamp: Date.now(),
          },
        ]);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  // Sync selection mode to the iframe
  useEffect(() => {
    const iframe = iframeRef.current;
    if (iframe && iframe.contentWindow) {
      iframe.contentWindow.postMessage(
        {
          type: "SET_SELECT_MODE",
          enabled: isSelectMode,
        },
        "*",
      );
    }
  }, [isSelectMode, htmlContent]);

  const fetchUrl = async () => {
    if (!url) return;
    setIsLoading(true);
    setResult(null);
    setSelectedElements([]);
    try {
      const res = await fetch(`/api/proxy?url=${encodeURIComponent(url)}`);
      if (!res.ok) throw new Error("Failed to fetch");
      const html = await res.text();
      setHtmlContent(html);
    } catch (err) {
      console.error(err);
      alert("Error fetching URL. Check logs.");
    } finally {
      setIsLoading(false);
    }
  };

  const updateElementDescription = (id: string, description: string) => {
    setSelectedElements((prev) =>
      prev.map((el) => (el.id === id ? { ...el, userDescription: description } : el)),
    );
  };

  const removeElement = (id: string) => {
    const elToRemove = selectedElements.find((el) => el.id === id);
    if (elToRemove && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        {
          type: "REMOVE_HIGHLIGHT",
          selector: elToRemove.selector,
        },
        "*",
      );
    }
    setSelectedElements((prev) => prev.filter((el) => el.id !== id));
  };

  const runScrape = async () => {
    if (!prompt) return;
    setIsScraping(true);
    setAgentSteps([]);
    setResult(null);

    let currentPrompt = prompt;
    let isFinished = false;
    let loopCount = 0;
    const MAX_LOOPS = 10;

    // We store the current HTML in a mutable way for the loop
    let currentHtml = htmlContent;

    while (!isFinished && loopCount < MAX_LOOPS) {
      loopCount++;
      const contextStr = selectedElements
        .map(
          (el) =>
            `Element: ${el.tag}\nSelector: ${el.selector}\nDescription: ${el.userDescription || "No description provided"}\nContent Sneak-peek: ${el.text}\nHTML Snippet: ${el.html}`,
        )
        .join("\n\n---\n\n");

      const snapshot = currentHtml.substring(0, 15000);

      const fullPrompt = `
        ${systemPrompt}

        User Goal: "${currentPrompt}"
        
        Example Elements (Guidance):
        ${contextStr || "No specific items pinned."}
        
        Current Page Snapshot (URL: ${url}): 
        ${snapshot}

        If you have already performed actions, consider the current state.
        RETURN A VALID JSON OBJECT ONLY.
      `;

      try {
        const response = await ai.models.generateContent({
          model: selectedModel,
          contents: [{ role: "user", parts: [{ text: fullPrompt }] }],
          config: { responseMimeType: "application/json" },
        });

        const text = response.text || "{}";
        const json = JSON.parse(text);
        console.log('json: ', json)
        setAgentSteps((prev) => [
          ...prev,
          {
            id: Math.random().toString(36),
            type: "thought",
            content: json.thought,
            timestamp: Date.now(),
          },
        ]);

        if (json.action === "EXTRACT") {
          setResult(JSON.stringify(json.data, null, 2));
          isFinished = true;
          setAgentSteps((prev) => [
            ...prev,
            {
              id: Math.random().toString(36),
              type: "result",
              content: "Data successfully extracted.",
              timestamp: Date.now(),
            },
          ]);
        } else if (json.action === "NAVIGATE") {
          setAgentSteps((prev) => [
            ...prev,
            {
              id: Math.random().toString(36),
              type: "action",
              content: `Navigating to ${json.url}...`,
              timestamp: Date.now(),
            },
          ]);
          setUrl(json.url);
          // Special fetch for navigation that updates the state
          const res = await fetch(
            `/api/proxy?url=${encodeURIComponent(json.url)}`,
          );
          currentHtml = await res.text();
          setHtmlContent(currentHtml);
          await new Promise((r) => setTimeout(r, 2000));
        } else if (json.action === "CLICK" || json.action === "TYPE") {
          setAgentSteps((prev) => [
            ...prev,
            {
              id: Math.random().toString(36),
              type: "action",
              content: `${json.action} on ${json.selector}`,
              timestamp: Date.now(),
            },
          ]);

          iframeRef.current?.contentWindow?.postMessage(
            {
              type: "EXECUTE_ACTION",
              action: json.action,
              selector: json.selector,
              value: json.value,
            },
            "*",
          );

          // After interaction, wait for possible render
          await new Promise((r) => setTimeout(r, 2500));
          // Note: In a real proxy, we'd re-capture the DOM here.
          // Since it's an iframe doc, we'll try to get the latest HTML if possible
          // But for this demo, we'll rely on the AI's internal state unless navigation occurs.
        }
      } catch (err) {
        console.error(err);
        setAgentSteps((prev) => [
          ...prev,
          {
            id: Math.random().toString(36),
            type: "error",
            content: "AI failed to process. Retrying or stopping.",
            timestamp: Date.now(),
          },
        ]);
        break;
      }
    }

    setIsScraping(false);
  };

  return (
    <div className="flex flex-col h-screen bg-[#FDFCFB] text-[#1a1a1a] font-sans">
      {/* Header */}
      <header className="border-b border-gray-200 py-3 px-6 flex items-center justify-between bg-white z-10">
        <div className="flex items-center gap-3">
          <div className="bg-[#141414] p-1.5 rounded-lg">
            <Globe className="text-white w-4 h-4" />
          </div>
          <div>
            <h1 className="font-bold text-base tracking-tight">
              Click to Train
            </h1>
          </div>
        </div>

        <div className="flex-1 max-w-xl mx-8">
          <div className="relative group">
            <div className="absolute inset-y-0 left-3 flex items-center pointer-events-none text-gray-400">
              <Search className="w-3.5 h-3.5" />
            </div>
            <input
              type="text"
              placeholder="https://example.com"
              className="w-full pl-10 pr-28 py-1.5 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:border-blue-500 transition-all text-sm"
              value={url}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setUrl(e.target.value)
              }
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) =>
                e.key === "Enter" && fetchUrl()
              }
            />
            <button
              onClick={fetchUrl}
              disabled={isLoading || !url}
              className="absolute right-1 top-1 bottom-1 px-3 bg-[#141414] text-white rounded-md text-xs font-semibold hover:bg-black transition-colors disabled:opacity-50"
            >
              {isLoading ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                "Load Site"
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${
              isSelectMode
                ? "bg-blue-600 text-white shadow-md"
                : "bg-white border border-gray-200 hover:bg-gray-50"
            }`}
            onClick={() => setIsSelectMode(!isSelectMode)}
            disabled={!htmlContent}
          >
            <MousePointer2 className="w-3.5 h-3.5" />
            {isSelectMode ? "Selection Active" : "Pin Elements"}
          </button>

          <button
            onClick={() => setIsSettingsOpen(true)}
            className="p-2 hover:bg-gray-100 rounded-lg text-gray-500 transition-colors"
            title="Open settings"
            aria-label="Open settings"
          >
            <SettingsIcon className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Main Layout */}
      <main className="flex-1 flex flex-col overflow-hidden">
        {/* Top: Web Canvas */}
        <div className="flex-1 bg-[#F5F5F7] p-4 relative flex gap-4 overflow-hidden">
          <div className="flex-1 relative overflow-hidden">
            {!htmlContent ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-12 text-center bg-white rounded-xl">
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="max-w-md"
                >
                  <Sparkles className="w-10 h-10 text-blue-500 mx-auto mb-6" />
                  <h2 className="text-xl font-bold mb-3 italic">
                    Visual Training Context
                  </h2>
                  <p className="text-gray-500 text-sm mb-6">
                    Enter a URL to begin pinning example elements for the AI.
                  </p>
                </motion.div>
              </div>
            ) : (
              <div className="h-full w-full relative bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                <iframe
                  ref={iframeRef}
                  srcDoc={htmlContent}
                  className="w-full h-full border-none"
                  title="Scraped Website"
                />
                {isSelectMode && (
                  <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-[#141414]/90 backdrop-blur-md text-white px-4 py-2 rounded-full text-[10px] font-bold tracking-wider flex items-center gap-3 shadow-2xl z-20 pointer-events-none">
                    <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-pulse" />
                    PINNING MODE ACTIVE
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Agent Steps Side Panel */}
          {(isScraping || agentSteps.length > 0) && (
            <div className="w-72 bg-white rounded-xl border border-gray-200 flex flex-col shadow-sm overflow-hidden">
              <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex items-center justify-between">
                <h3 className="text-[10px] font-black uppercase tracking-widest text-gray-400">
                  Agent Execution Log
                </h3>
                {isScraping && (
                  <Loader2 className="w-3 h-3 animate-spin text-blue-500" />
                )}
              </div>
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {agentSteps.map((step) => (
                  <div key={step.id} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-[9px] font-bold uppercase tracking-tighter ${
                          step.type === "thought"
                            ? "text-purple-500"
                            : step.type === "action"
                              ? "text-blue-500"
                              : step.type === "error"
                                ? "text-red-500"
                                : "text-green-500"
                        }`}
                      >
                        {step.type}
                      </span>
                      <span className="text-[8px] text-gray-300">
                        {new Date(step.timestamp).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="text-xs text-gray-600 leading-relaxed bg-gray-50 p-2 rounded-lg border border-gray-100">
                      {step.content}
                    </p>
                  </div>
                ))}
                {isScraping && (
                  <div className="flex items-center gap-2 p-2">
                    <div className="flex gap-1">
                      <div className="w-1 h-1 bg-blue-300 rounded-full animate-bounce [animation-delay:-0.3s]" />
                      <div className="w-1 h-1 bg-blue-300 rounded-full animate-bounce [animation-delay:-0.15s]" />
                      <div className="w-1 h-1 bg-blue-300 rounded-full animate-bounce" />
                    </div>
                    <span className="text-[10px] text-gray-400 italic">
                      Agent is reasoning...
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom: Chat-style Control Panel */}
        <div className="border-t border-gray-200 bg-white p-6 h-[20vh] overflow-y-auto">
          <div className="max-w-4xl mx-auto relative">
            {selectedElements.length > 0 && (
              <div className="flex flex-col gap-3 mb-4">
                <button
                  onClick={() => setIsContextOpen(!isContextOpen)}
                  className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-100 w-fit hover:bg-blue-100 transition-colors"
                >
                  <span className="w-1.5 h-1.5 bg-blue-500 rounded-full" />
                  <span className="text-[10px] font-bold text-blue-600 uppercase tracking-tighter">
                    {selectedElements.length} Elements Pinned
                  </span>
                  <ChevronRight
                    className={`w-3 h-3 text-blue-400 transition-transform ${isContextOpen ? "rotate-90" : ""}`}
                  />
                </button>

                <AnimatePresence>
                  {isContextOpen && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-1">
                        {selectedElements.map((el) => (
                          <div
                            key={el.id}
                            className="bg-gray-50 border border-gray-100 rounded-xl p-3 flex flex-col gap-2 relative group"
                          >
                            <div className="flex items-start justify-between">
                              <div className="flex items-center gap-2 overflow-hidden">
                                <span className="bg-white px-1.5 py-0.5 rounded border border-gray-200 text-[9px] font-mono font-bold text-gray-500 shrink-0">
                                  {el.tag}
                                </span>
                                <span className="text-[10px] text-gray-400 truncate font-mono">
                                  {el.selector}
                                </span>
                              </div>
                              <button
                                onClick={() => removeElement(el.id)}
                                className="p-1 text-gray-300 hover:text-red-500 transition-colors"
                              >
                                <X className="w-3 x-3" />
                              </button>
                            </div>
                            <textarea
                              placeholder="Describe what this element is (e.g. 'Product Price')"
                              className="w-full p-2 text-[11px] bg-white border border-gray-200 rounded-md focus:outline-none focus:border-blue-400 resize-none"
                              rows={1}
                              value={el.userDescription || ""}
                              onChange={(e) =>
                                updateElementDescription(el.id, e.target.value)
                              }
                            />
                          </div>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}

            <div className="relative flex items-center">
              <label htmlFor="prompt-input" className="sr-only">
                Ask the AI to extract specific data from the page
              </label>
              <textarea
                id="prompt-input"
                className="w-full pl-4 pr-16 py-4 text-sm bg-gray-50/50 border border-gray-100 rounded-2xl focus:outline-none focus:border-blue-500 transition-all resize-none shadow-sm min-h-[60px]"
                rows={1}
                placeholder="Ask the AI to extract specific data from the page..."
                value={prompt}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                  setPrompt(e.target.value)
                }
                onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    runScrape();
                  }
                }}
              />
              <button
                onClick={runScrape}
                disabled={isScraping || !prompt || !htmlContent}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2.5 bg-[#141414] text-white rounded-xl hover:bg-black transition-all shadow-md disabled:opacity-20 disabled:cursor-not-allowed"
              >
                {isScraping ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Send className="w-5 h-5" />
                )}
              </button>
            </div>
          </div>
        </div>
      </main>

      {/* Settings Modal */}
      <AnimatePresence>
        {isSettingsOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center p-6"
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="bg-white w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden"
            >
              <div className="p-6 border-b border-gray-100 flex items-center justify-between">
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <SettingsIcon className="w-4 h-4 text-gray-400" />
                  Agent Configuration
                </h2>
                <button
                  onClick={() => setIsSettingsOpen(false)}
                  className="p-2 hover:bg-gray-100 rounded-full"
                  title="Close settings"
                  aria-label="Close settings"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-8 space-y-8 overflow-y-auto max-h-[70vh]">
                <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-4 block">
                    AI Engine Selection
                  </label>
                  <div className="grid grid-cols-1 gap-2">
                    {MODELS.map((m) => (
                      <button
                        key={m.id}
                        onClick={() => setSelectedModel(m.id)}
                        className={`text-left p-4 rounded-2xl border transition-all ${
                          selectedModel === m.id
                            ? "bg-blue-50 border-blue-500 ring-4 ring-blue-50"
                            : "bg-white border-gray-100 hover:border-gray-300"
                        }`}
                      >
                        <p
                          className={`text-xs font-bold mb-0.5 ${selectedModel === m.id ? "text-blue-700" : "text-gray-700"}`}
                        >
                          {m.name}
                        </p>
                        <p className="text-[10px] text-gray-400">{m.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="system-prompt"
                    className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-4 block"
                  >
                    Base System Prompt
                  </label>
                  <textarea
                    id="system-prompt"
                    className="w-full h-32 p-4 text-xs bg-gray-50 border border-gray-100 rounded-2xl focus:outline-none focus:border-blue-500 transition-all resize-none shadow-inner font-mono text-gray-600"
                    value={systemPrompt}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setSystemPrompt(e.target.value)
                    }
                  />
                  <p className="text-[10px] text-gray-400 mt-2">
                    These instructions define the core personality and rules for
                    the scraping agent.
                  </p>
                </div>
              </div>

              <div className="p-6 bg-gray-50 border-t border-gray-100 flex justify-end">
                <button
                  onClick={() => setIsSettingsOpen(false)}
                  className="px-8 py-2.5 bg-[#141414] text-white rounded-xl text-sm font-bold hover:bg-black shadow-md"
                >
                  Save Configuration
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Result Backdrop */}
      <AnimatePresence>
        {result && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-md z-[110] flex items-center justify-center p-8"
          >
            <motion.div
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              className="bg-white w-full max-w-4xl max-h-[85vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden"
            >
              <div className="p-6 border-b border-gray-100 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="bg-green-100 p-2 rounded-lg text-green-600">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <h2 className="text-xl font-bold">Extracted Data</h2>
                </div>
                <button
                  onClick={() => setResult(null)}
                  className="p-2 hover:bg-gray-100 rounded-full"
                  title="Close results"
                  aria-label="Close results"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-4 md:p-8 bg-gray-50/50">
                <div className="prose prose-sm max-w-none prose-slate whitespace-pre-wrap">
                  {result}
                </div>
              </div>
              <div className="p-6 border-t border-gray-100 bg-white flex justify-end gap-3">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(result);
                    alert("Copied!");
                  }}
                  className="px-6 py-2 border border-gray-200 rounded-full text-sm font-semibold hover:bg-gray-100"
                >
                  Copy Text
                </button>
                <button
                  onClick={() => setResult(null)}
                  className="px-8 py-2 bg-[#141414] text-white rounded-full text-sm font-bold hover:bg-black"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
