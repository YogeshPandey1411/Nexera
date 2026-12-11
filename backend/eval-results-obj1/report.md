Evaluation of 116 questions and 12 leakage probes. Config: {"genModel":"gemini-3.5-flash-lite","generate":false,"judge":false,"judgeModel":null,"topK":4}; chunking: 200/40.

### Retrieval quality

| Strategy | Hit@k | MRR@k | Precision@k | Hit@k (hard) |
|---|---|---|---|---|
| keyword | 80.0% | 0.720 | 29.6% | 33.3% |
| dense | 100.0% | 0.919 | 34.5% | 100.0% |
| hybrid | 92.0% | 0.820 | 30.0% | 72.2% |
| hybrid_rerank | 100.0% | 0.995 | 35.3% | 100.0% |

### Answer quality, hallucination and tenant isolation

| Strategy | Accuracy | Fact recall | Hallucination (response) | Hallucination (claim) | Correct abstention | Tenant leaks |
|---|---|---|---|---|---|---|
| keyword | n/a | n/a | n/a | n/a | n/a | 0/12 |
| dense | n/a | n/a | n/a | n/a | n/a | 0/12 |
| hybrid | n/a | n/a | n/a | n/a | n/a | 0/12 |
| hybrid_rerank | n/a | n/a | n/a | n/a | n/a | 0/12 |

### Latency and estimated cost

| Strategy | Retrieval p50 (ms) | Generation p50 (ms) | Total p50 (ms) | Total p95 (ms) | Est. cost / 1k queries (USD) |
|---|---|---|---|---|---|
| keyword | 39 | 0 | 39 | 67 | 0.000 |
| dense | 459 | 0 | 459 | 538 | 0.002 |
| hybrid | 453 | 0 | 453 | 1054 | 0.002 |
| hybrid_rerank | 1405 | 0 | 1405 | 5065 | 0.065 |
