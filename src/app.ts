import { statsRouter } from "./stats/preview"; 
import express from "express";
import { SIGNATURE_HEADER } from "../contracts/api";
import { createGroupStore } from "./groups/groups";
import { SplitError, splitExpenses } from "./split/split";
import {
  WalletError,
  createPaymentStore,
  parseWebhook,
  verifySignature,
} from "./wallet/wallet";

export function createApp(): express.Express {
  const app = express();
  const store = createPaymentStore();

  // Webhook cần raw body để kiểm chữ ký (R12) nên đăng ký trước express.json().
  app.post(
    "/webhooks/wallet",
    express.raw({ type: () => true }),
    (req, res) => {
      const secret = process.env.WALLET_WEBHOOK_SECRET;
      if (!secret) {
        res.status(500).json({ error: "SECRET_NOT_CONFIGURED" });
        return;
      }
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!verifySignature(raw, req.header(SIGNATURE_HEADER), secret)) {
        res.status(401).json({ error: "INVALID_SIGNATURE" });
        return;
      }
      try {
        let json: unknown;
        try {
          json = JSON.parse(raw.toString("utf8"));
        } catch {
          throw new WalletError("INVALID_REQUEST");
        }
        res.json({ status: store.record(parseWebhook(json)) });
      } catch (err) {
        if (err instanceof WalletError) {
          res.status(400).json({ error: err.code });
          return;
        }
        throw err;
      }
    },
  );

  app.get("/wallet/payments", (_req, res) => {
    res.json({ payments: store.list() });
  });

  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/split", (req, res) => {
    try {
      res.json(splitExpenses(req.body));
    } catch (err) {
      if (err instanceof SplitError) {
        res.status(400).json({ error: err.code });
        return;
      }
      throw err;
    }
  });

  const groups = createGroupStore();
  const groupRoute =
    (handle: (req: express.Request, res: express.Response) => void): express.RequestHandler =>
    (req, res) => {
      try {
        handle(req, res);
      } catch (err) {
        if (err instanceof SplitError) {
          res.status(400).json({ error: err.code });
          return;
        }
        throw err;
      }
    };

  app.post("/groups", groupRoute((req, res) => {
    res.status(201).json({ id: groups.create(req.body) });
  }));

  app.post("/groups/:id/expenses", groupRoute((req, res) => {
    groups.addExpense(req.params.id, req.body);
    res.status(201).json({ status: "recorded" });
  }));

  app.get("/groups/:id/summary", groupRoute((req, res) => {
    res.json(groups.summary(req.params.id, store.list()));
  }));

  app.use(statsRouter);

  return app;
}
