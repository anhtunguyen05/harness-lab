import express from 'express'
import { SplitError, splitExpenses } from './split/split'

export function createApp(): express.Express {
  const app = express()
  app.use(express.json())

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' })
  })

  app.post('/split', (req, res) => {
    try {
      res.json(splitExpenses(req.body))
    } catch (err) {
      if (err instanceof SplitError) {
        res.status(400).json({ error: err.code })
        return
      }
      throw err
    }
  })

  return app
}
