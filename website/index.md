---
layout: home

hero:
  name: Mutaflow
  text: Mutations that survive real users
  tagline: Optimistic UI, retries, conflicts, offline queues and cache invalidation for React and Next.js Server Actions — declared once, tested like code.
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: How a Run Works
      link: /guide/lifecycle
    - theme: alt
      text: GitHub
      link: https://github.com/javaquasar/mutaflow

features:
  - title: One contract, both sides
    details: defineMutation declares the name, the input schema and the cache contract once. The server action applies it; the client flow reports exactly what was invalidated.
    link: /features/mutations
  - title: Optimistic, without lies
    details: Each run's optimistic update is a layer over the confirmed data. Fresh data keeps runs in flight on top; a failed run removes only its own layer.
    link: /features/optimistic-layers
  - title: Safe to retry
    details: Every run carries a mutation id. The server runs it once, retries replay the stored answer, and a stale edit becomes a conflict you can merge.
    link: /features/idempotency
  - title: Offline and across tabs
    details: The outbox keeps runs until the server answers, after reloads too. Tabs share mutation state and queues with BroadcastChannel and Web Locks.
    link: /features/outbox
  - title: Races, found before users do
    details: Record a race in production and replay it as a test, or let fuzzRaces try hundreds of orders of answers, lost responses and cancels.
    link: /features/record-replay
  - title: Guard rails
    details: Server guards (authorize, rate limits, audit), sagas with compensation, realtime invalidations, an ESLint plugin and a contract matrix CLI for CI.
    link: /features/server-guards
---
