import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import axios from "axios";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";
import puppeteer from "puppeteer";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // SSE endpoint for AI scraping
  app.post("/api/scrape", async (req, res) => {
    // Keep alive for SSE
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const sendEvent = (type: string, data: any) => {
      res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const { url, prompt, systemPrompt, selectedElements, selectedModel } = req.body;
    
    if (!url || !prompt) {
      sendEvent('error', { message: 'URL and prompt are required' });
      res.end();
      return;
    }

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    let browser;

    try {
      browser = await puppeteer.launch({ 
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
      });
      const page = await browser.newPage();
      
      sendEvent('step', { type: 'action', content: `Navigating to ${url}...`, timestamp: Date.now() });
      await page.goto(url, { waitUntil: 'networkidle2' });

      let currentPrompt = prompt;
      let isFinished = false;
      let loopCount = 0;
      const MAX_LOOPS = 10;

      while (!isFinished && loopCount < MAX_LOOPS) {
        loopCount++;

        const currentHtml = await page.content();
        // optionally remove script and style tags to make it smaller
        const $ = cheerio.load(currentHtml);
        $('script, style, svg, img').remove();
        const cleanHtml = $.html();
        const snapshot = cleanHtml.substring(0, 15000);

        const contextStr = selectedElements
          .map((el: any) => `Element: ${el.tag}\nSelector: ${el.selector}\nDescription: ${el.userDescription || "No description provided"}\nContent Sneak-peek: ${el.text}`)
          .join("\n\n---\n\n");

        const systemInstruction = `
          ${systemPrompt}

          Example Elements (Guidance):
          ${contextStr || "No specific items pinned."}
        `;

        const userMessage = `
          User Goal: "${currentPrompt}"
          
          Current Page URL: ${page.url()}
          Current Page Snapshot: 
          ${snapshot}

          If you have already performed actions, consider the current state.
          RETURN A VALID JSON OBJECT ONLY.
        `;

        sendEvent('step', { type: 'thought', content: 'Agent is reasoning...', timestamp: Date.now() });

        const response = await ai.models.generateContent({
          model: selectedModel || "gemini-2.0-flash",
          contents: [{ role: "user", parts: [{ text: userMessage }] }],
          config: {
            systemInstruction: { parts: [{ text: systemInstruction }] },
            responseMimeType: "application/json"
          },
        });

        const resultText = response.text || "{}";
        const json = JSON.parse(resultText);

        sendEvent('step', { type: 'thought', content: json.thought, timestamp: Date.now() });

        if (json.action === "EXTRACT") {
          sendEvent('result', { data: JSON.stringify(json.data, null, 2) });
          isFinished = true;
          sendEvent('step', { type: 'result', content: 'Data successfully extracted.', timestamp: Date.now() });
        } else if (json.action === "NAVIGATE") {
          sendEvent('step', { type: 'action', content: `Navigating to ${json.url}...`, timestamp: Date.now() });
          await page.goto(json.url, { waitUntil: 'networkidle2' });
          await new Promise(r => setTimeout(r, 2000));
        } else if (json.action === "CLICK") {
          sendEvent('step', { type: 'action', content: `Clicking on ${json.selector}`, timestamp: Date.now() });
          await page.click(json.selector).catch(e => sendEvent('error', { message: 'Click failed: ' + e.message }));
          await new Promise(r => setTimeout(r, 2000));
        } else if (json.action === "TYPE") {
          sendEvent('step', { type: 'action', content: `Typing "${json.value}" into ${json.selector}`, timestamp: Date.now() });
          await page.type(json.selector, json.value).catch(e => sendEvent('error', { message: 'Type failed: ' + e.message }));
          await new Promise(r => setTimeout(r, 2000));
        }
      }

    } catch (err: any) {
      console.error(err);
      sendEvent('error', { message: err.message || 'Scrape error' });
    } finally {
      if (browser) {
        await browser.close();
      }
      res.end();
    }
  });

  // Proxy endpoint to fetch external websites and bypass CORS
  app.get("/api/proxy", async (req, res) => {
    const targetUrl = req.query.url as string;
    if (!targetUrl) {
      return res.status(400).send("URL parameter is required");
    }

    try {
      const response = await axios.get(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8'
        },
        timeout: 15000,
      });

      let html = response.data;
      const $ = cheerio.load(html);

      // Inject <base> tag to help relative assets load
      if ($('head').length > 0) {
        $('head').prepend(`<base href="${targetUrl}">`);
      } else {
        $('html').prepend(`<head><base href="${targetUrl}"></head>`);
      }

      // Inject Selection Script
      const selectionScript = `
        <script>
          (function() {
            let isSelectMode = false;
            
            const style = document.createElement('style');
            style.innerHTML = ".ctt-hover { outline: 2px dashed #3b82f6 !important; background-color: rgba(59, 130, 246, 0.1) !important; cursor: crosshair !important; z-index: 2147483647 !important; } .ctt-selected { outline: 2px solid #ef4444 !important; background-color: rgba(239, 68, 68, 0.15) !important; z-index: 2147483646 !important; }";
            document.head.appendChild(style);

            window.addEventListener('message', (e) => {
              if (e.data.type === 'SET_SELECT_MODE') {
                isSelectMode = e.data.enabled;
                if (!isSelectMode) {
                  document.querySelectorAll('.ctt-hover').forEach(el => el.classList.remove('ctt-hover'));
                }
              }
              if (e.data.type === 'REMOVE_HIGHLIGHT') {
                const els = document.querySelectorAll('.ctt-selected');
                els.forEach(el => {
                  if (getSelector(el) === e.data.selector) {
                    el.classList.remove('ctt-selected');
                  }
                });
              }
              
              // NEW: Action Execution
              if (e.data.type === 'EXECUTE_ACTION') {
                const { action, selector, value } = e.data;
                const el = document.querySelector(selector);
                if (!el) {
                  window.parent.postMessage({ type: 'ACTION_FAILED', error: 'Element not found: ' + selector }, '*');
                  return;
                }

                try {
                  if (action === 'CLICK') {
                    el.click();
                    window.parent.postMessage({ type: 'ACTION_SUCCESS', action: 'CLICK' }, '*');
                  } else if (action === 'TYPE') {
                    el.value = value;
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                    window.parent.postMessage({ type: 'ACTION_SUCCESS', action: 'TYPE' }, '*');
                  }
                } catch (err) {
                  window.parent.postMessage({ type: 'ACTION_FAILED', error: err.message }, '*');
                }
              }
            });

            document.addEventListener('mouseover', (e) => {
              if (!isSelectMode) return;
              e.target.classList.add('ctt-hover');
            }, true);

            document.addEventListener('mouseout', (e) => {
              if (!isSelectMode) return;
              e.target.classList.remove('ctt-hover');
            }, true);

            document.addEventListener('click', (e) => {
              if (!isSelectMode) return;
              e.preventDefault();
              e.stopPropagation();

              const el = e.target;
              const selector = getSelector(el);

              if (el.classList.contains('ctt-selected')) {
                el.classList.remove('ctt-selected');
                window.parent.postMessage({
                  type: 'ELEMENT_DESELECTED',
                  payload: { selector }
                }, '*');
              } else {
                el.classList.add('ctt-selected');
                
                const data = {
                  type: 'ELEMENT_SELECTED',
                  payload: {
                    tag: el.tagName.toLowerCase(),
                    text: el.innerText.substring(0, 500).trim(),
                    html: el.outerHTML.substring(0, 1000),
                    selector: selector
                  }
                };
                window.parent.postMessage(data, '*');
              }
            }, true);

            function getSelector(el) {
              if (el.id) return '#' + el.id;
              let path = [];
              while (el.nodeType === Node.ELEMENT_NODE) {
                let name = el.nodeName.toLowerCase();
                let sib = el, nth = 1;
                while (sib = sib.previousElementSibling) {
                  if (sib.nodeName.toLowerCase() == name) nth++;
                }
                path.unshift(name + (nth != 1 ? ':nth-of-type(' + nth + ')' : ''));
                el = el.parentNode;
                if (!el || el.nodeType !== Node.ELEMENT_NODE) break;
              }
              return path.join(' > ');
            }
          })();
        </script>
      `;
      $('body').append(selectionScript);
      
      res.set("Content-Type", "text/html");
      res.send($.html());
    } catch (error: any) {
      console.error("Proxy error:", error.message);
      res.status(500).send(`Failed to fetch URL: ${error.message}`);
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
