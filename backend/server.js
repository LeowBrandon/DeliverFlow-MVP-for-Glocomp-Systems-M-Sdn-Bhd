import express from 'express';

const app = express();
const PORT = 3001;

app.use(express.json());

app.get('/api/health', (req, res) => {
    res.json({
    status: 'ok',
    service: 'DeliverFlow API'
  });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`DeliverFlow API: http://127.0.0.1:${PORT}`);
});