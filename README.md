# Blockchain Academy

An interactive, visual blockchain curriculum — a slide-based web app that teaches blockchain from first principles through smart contracts and real-world delivery. Built with React, Vite, and Tailwind CSS.

🔗 **Live:** [blockchainacademy.online](https://blockchainacademy.online)

## What this is

Blockchain Academy is the open courseware behind the blockchain programme taught at [NOVA SBE](https://www.novasbe.unl.pt). Instead of static slides or a PDF, each lesson is an interactive page with live visualizations (hashing, Merkle trees, block building, consensus), worked examples, in-browser quizzes, and hands-on testnet exercises.

It's built for two audiences:

- **Students** following the course — a structured, self-paced path through four courses, in English and Portuguese.
- **Anyone curious** about how blockchains actually work, who wants to learn by seeing and doing rather than reading.

## Courses

| # | Course | What it covers |
|---|--------|----------------|
| 01 | **Blockchain Fundamentals** | DLT, hashing, Merkle trees, blocks, wallets, transactions, consensus |
| 02 | **Blockchain Platforms** | Ethereum and the broader platform landscape, tokens, scaling |
| 03 | **Smart Contracts** | Writing and reasoning about contracts, oracles, on/off-chain design, security |
| 04 | **Project Management** | Running blockchain projects: stakeholders, delivery, trade-offs |

Each course is broken into sections with its own learning objectives, summary, and quick reference. Content is fully localized in **English** and **Portuguese**.

## Tech Stack

- **React 18** + **React Router 7**
- **Vite 6** (build tool)
- **Tailwind CSS 4** (styling)
- **shadcn/ui** + **Radix UI** (component library)
- **MUI** (supplemental components)
- **Recharts**, **Motion**, **Lucide React**
- **i18next** (English / Portuguese localization)

## Getting Started

```bash
# Install dependencies
npm install

# Start the development server
npm run dev

# Build for production
npm run build
```

The dev server runs at `http://localhost:5173` by default.

## Project Structure

```
src/
├── app/
│   ├── components/
│   │   ├── blockchain/     # Interactive blockchain visualizations
│   │   ├── navigation/     # Course and section navigation
│   │   ├── shared/         # Reusable shared components
│   │   ├── templates/      # Slide layout templates
│   │   └── ui/             # shadcn/ui base components
│   ├── pages/              # Route-level page components
│   ├── i18n/               # Localization setup
│   ├── routes.ts           # React Router configuration
│   ├── Root.tsx            # App shell
│   └── App.tsx
├── locales/                # EN / PT translation strings per course
├── assets/                 # Images and course media
├── styles/                 # Global CSS, theme, fonts
└── main.tsx
```

## Instructors

- **Helder Salvador** — Blockchain Engineer & Teacher, Blockchain Specialist @ NOVA SBE
- **Shayan Eskandari** — Blockchain Engineer & Teacher
- **Leid Zejnilovnic** — Blockchain Engineer & Teacher

## Attributions

This project uses components from [shadcn/ui](https://ui.shadcn.com/) under the [MIT License](https://github.com/shadcn-ui/ui/blob/main/LICENSE.md).

Photos sourced from [Unsplash](https://unsplash.com) under the [Unsplash License](https://unsplash.com/license).

See [ATTRIBUTIONS.md](ATTRIBUTIONS.md) for full details.

## Supported by

Blockchain Academy is developed at **NOVA SBE** and supported by:

- [NOVA SBE](https://www.novasbe.unl.pt) — Nova School of Business and Economics
- [Blockchain.pt](https://www.blockchain.pt) — Portugal's blockchain competence network
- [PRR — Recuperar Portugal](https://recuperarportugal.gov.pt) — Recovery and Resilience Plan funding
- [Ripple UBRI](https://ripple.com/impact/ubri/) — University Blockchain Research Initiative

Maintained under the NOVA SBE blockchain organization: [github.com/novasbe-blockchain](https://github.com/novasbe-blockchain)
