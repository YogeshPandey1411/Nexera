Evaluation of 10 questions and 12 leakage probes. Config: {"genModel":"gemini-3.5-flash-lite","generate":true,"judge":true,"judgeModel":"gemini-3.5-flash","topK":4}; chunking: 200/40.

### Retrieval quality

| Strategy | Hit@k | MRR@k | Precision@k | Hit@k (hard) |
|---|---|---|---|---|
| baseline | n/a | n/a | n/a | n/a |
| keyword | 80.0% | 0.720 | 29.6% | 33.3% |
| dense | 100.0% | 0.919 | 34.5% | 100.0% |
| hybrid | 90.0% | 0.850 | 32.5% | 66.7% |
| hybrid_rerank | 100.0% | 0.995 | 35.3% | 100.0% |

### Answer quality, hallucination and tenant isolation

| Strategy | Accuracy | Fact recall | Hallucination (response) | Hallucination (claim) | Correct abstention | Tenant leaks |
|---|---|---|---|---|---|---|
| baseline | 40.0% | 40.0% | 90.0% | 80.0% | n/a | 0/0 |
| keyword | n/a | n/a | n/a | n/a | n/a | 0/12 |
| dense | n/a | n/a | n/a | n/a | n/a | 0/12 |
| hybrid | 90.0% | 90.0% | 10.0% | 10.0% | n/a | 0/12 |
| hybrid_rerank | n/a | n/a | n/a | n/a | n/a | 0/12 |

### Latency and estimated cost

| Strategy | Retrieval p50 (ms) | Generation p50 (ms) | Total p50 (ms) | Total p95 (ms) | Est. cost / 1k queries (USD) |
|---|---|---|---|---|---|
| baseline | 0 | 950 | 950 | 1628 | 0.015 |
| keyword | 39 | 0 | 39 | 67 | 0.000 |
| dense | 459 | 0 | 459 | 538 | 0.002 |
| hybrid | 503 | 815 | 1357 | 1991 | 0.040 |
| hybrid_rerank | 1405 | 0 | 1405 | 5065 | 0.065 |
