// /*
// Copyright 2019 Google LLC

// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at

//     https://www.apache.org/licenses/LICENSE-2.0

// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
// */
// const express = require("express");
// const path = require("path");
// const app = express();
// const port = process.env.PORT || 80;

// //Load orders and products for pseudo database
// const orders = require("../data/orders.json").orders;
// const products = require("../data/products.json").products;

// //Serve website
// app.use(express.static(path.join(__dirname, "..", "public")));
// app.use(express.json());

// //Get all products
// app.get("/service/products", (req, res) => res.json(products));

// //Get products by ID
// app.get("/service/products/:id", (req, res) =>
//   res.json(products.find((product) => product.id === req.params.id))
// );

// //Get all orders
// app.get("/service/orders", (req, res) => res.json(orders));

// //Get orders by ID
// app.get("/service/orders/:id", (req, res) =>
//   res.json(orders.find((order) => order.id === req.params.id))
// );

// // ===== Extra Credit stub APIs =====

// // EC-1: Checkout → Relational DB (later)
// app.post("/api/checkout", (req, res) => {
//   const { product, quantity, user } = req.body || {};
//   res.json({
//     orderId: "stub-" + Date.now(),
//     product,
//     quantity,
//     user
//   });
// });

// // EC-2: Inventory → NoSQL (later)
// app.get("/api/inventory", (req, res) => {
//   res.json(products.map(p => ({
//     sku: p.id,
//     name: p.name,
//     available: true
//   })));
// });

// // EC-3: Serverless service (later)
// app.post("/api/notify", (req, res) => {
//   const { message } = req.body || {};
//   res.json({
//     ok: true,
//     echoed: message,
//     note: "stub - will call serverless function later"
//   });
// });




// //Client side routing fix on page refresh or direct browsing to non-root directory
// app.get("/*", (req, res) => {
//   res.sendFile(path.join(__dirname, "..", "public", "index.html"), (err) => {
//     if (err) {
//       res.status(500).send(err);
//     }
//   });
// });

// //Start the server
// app.listen(port, () => console.log(`Monolith listening on port ${port}!`));


/************************ updated version with EC *************************/
const express = require("express");
const path = require("path");

// Ensure fetch exists on older Node runtimes (Node < 18)
if (typeof fetch === "undefined") {
  global.fetch = (...args) =>
    import("node-fetch").then(({ default: f }) => f(...args));
}

const app = express();
const port = process.env.PORT || 8080;

// Load orders and products for pseudo database
const orders = require("../data/orders.json").orders;
const products = require("../data/products.json").products;

// Serve website + JSON
app.use(express.static(path.join(__dirname, "..", "public")));
app.use(express.json());

// -------------------- Existing endpoints --------------------

// Get all products
app.get("/service/products", (req, res) => res.json(products));

// Get products by ID
app.get("/service/products/:id", (req, res) =>
  res.json(products.find((product) => product.id === req.params.id))
);

// Get all orders
app.get("/service/orders", (req, res) => res.json(orders));

// Get orders by ID
app.get("/service/orders/:id", (req, res) =>
  res.json(orders.find((order) => order.id === req.params.id))
);

// -------------------- EC helpers (lazy init) --------------------

let _firestore = null;
async function getFirestore() {
  if (_firestore) return _firestore;

  // Only attempt Firestore if enabled
  if (process.env.USE_FIRESTORE !== "true") return null;

  // Lazy require so local dev doesn't break if deps not installed yet
  // npm i @google-cloud/firestore
  // Uses Application Default Credentials on GCP (recommended)
  const { Firestore } = require("@google-cloud/firestore");
  _firestore = new Firestore({
    projectId: process.env.GCP_PROJECT_ID || undefined
  });
  return _firestore;
}

let _pgPool = null;
let _pgConnector = null;

async function getPgPool() {
  if (_pgPool) return _pgPool;

  // Only attempt Cloud SQL if enabled
  if (process.env.USE_CLOUDSQL !== "true") return null;

  // npm i pg @google-cloud/cloud-sql-connector
  const { Pool } = require("pg");
  const { Connector } = require("@google-cloud/cloud-sql-connector");

  const instanceConnectionName = process.env.INSTANCE_CONNECTION_NAME; // e.g. project:region:instance
  const dbUser = process.env.DB_USER;
  const dbPass = process.env.DB_PASS;
  const dbName = process.env.DB_NAME;

  if (!instanceConnectionName || !dbUser || !dbPass || !dbName) {
    throw new Error(
      "Missing DB env vars. Need INSTANCE_CONNECTION_NAME, DB_USER, DB_PASS, DB_NAME."
    );
  }

  _pgConnector = new Connector();

  // Public IP is simplest for beginners; later you can switch to PRIVATE if needed
  const clientOpts = await _pgConnector.getOptions({
    instanceConnectionName,
    ipType: process.env.DB_IP_TYPE || "PUBLIC" // PUBLIC | PRIVATE
  });

  _pgPool = new Pool({
    ...clientOpts,
    user: dbUser,
    password: dbPass,
    database: dbName,
    max: 5
  });

  // Ensure table exists (minimal schema)
  await _pgPool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      product TEXT NOT NULL,
      quantity INT NOT NULL,
      user_email TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  return _pgPool;
}

// -------------------- EC APIs --------------------

// EC-1: Checkout → Relational DB (Cloud SQL Postgres) when enabled
app.post("/api/checkout", async (req, res) => {
  const { product, quantity, user } = req.body || {};

  // Basic validation (keep minimal)
  const qty = Number(quantity || 1);
  if (!product || !Number.isFinite(qty) || qty < 1) {
    return res.status(400).json({ error: "Invalid payload: product + quantity required." });
  }

  // If Cloud SQL not enabled, return stub (local-friendly)
  if (process.env.USE_CLOUDSQL !== "true") {
    return res.json({
      mode: "stub",
      orderId: "stub-" + Date.now(),
      product,
      quantity: qty,
      user: user || null
    });
  }

  try {
    const pool = await getPgPool();
    if (!pool) {
      return res.status(500).json({ error: "Cloud SQL enabled but pool not initialized." });
    }

    const result = await pool.query(
      "INSERT INTO orders(product, quantity, user_email) VALUES($1, $2, $3) RETURNING id, created_at",
      [product, qty, user || null]
    );

    return res.json({
      mode: "cloudsql",
      orderId: String(result.rows[0].id),
      createdAt: result.rows[0].created_at,
      product,
      quantity: qty,
      user: user || null
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// EC-2: Inventory → Firestore when enabled
app.get("/api/inventory", async (req, res) => {
  // If Firestore not enabled, return stub based on local products
  if (process.env.USE_FIRESTORE !== "true") {
    return res.json(
      products.map((p) => ({
        sku: p.id,
        name: p.name,
        available: true
      }))
    );
  }

  try {
    const db = await getFirestore();
    if (!db) return res.status(500).json({ error: "Firestore enabled but not initialized." });

    // collection name configurable; default "inventory"
    const col = process.env.FIRESTORE_COLLECTION || "inventory";
    const snap = await db.collection(col).get();

    const items = [];
    snap.forEach((doc) => {
      items.push({ id: doc.id, ...doc.data() });
    });

    return res.json(items);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// EC-3: Serverless service → call Cloud Function when FUNCTION_URL is set
app.post("/api/notify", async (req, res) => {
  const { message } = req.body || {};
  const functionUrl = process.env.FUNCTION_URL;

  // Local stub if not set
  if (!functionUrl) {
    return res.json({
      mode: "stub",
      ok: true,
      echoed: message || "",
      note: "Set FUNCTION_URL to call a real Cloud Function later"
    });
  }

  try {
    const r = await fetch(functionUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: message || "" })
    });

    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }

    if (!r.ok) {
      return res.status(502).json({ error: "Function call failed", details: data });
    }

    return res.json({
      mode: "serverless",
      ok: true,
      functionResponse: data
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// Client-side routing fix
app.get("/*", (req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "index.html"), (err) => {
    if (err) res.status(500).send(err);
  });
});

// Start server
app.listen(port, () => console.log(`Monolith listening on port ${port}!`));

// Clean up Cloud SQL connector on exit (optional safety)
process.on("SIGINT", async () => {
  try {
    if (_pgPool) await _pgPool.end();
    if (_pgConnector) await _pgConnector.close();
  } finally {
    process.exit(0);
  }
});


