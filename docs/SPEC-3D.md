# 3D office: the owner's plan (as pasted by the owner, 2026-11-13)

Progress against this plan is logged in `docs/PROGRESS.md` ("3D office").

HOW TO RUN THIS (read first):
- This is a big job. Do it in phases and STOP after each one for my approval: Phase A = building + 10 characters + chat/panel redesign preview only (no live data). Phase B = live data and agent movement. Phase C = moving chat, jobs, settings and approvals inside the 3D office.
- In Phase A, start with ONE room (reception with Maya) at full quality, plus the redesigned chat, and show me screenshots before building the other rooms in the same style.
- Keep the 2D office as the default screen until I approve the 3D office as finished. Do not merge into main until I say so.
- Performance budget: at least 30 frames per second on a normal Windows laptop; use simple shapes, shared textures and low-poly models. If a feature hurts speed, simplify it and tell me.
- Before each phase, tell me roughly how big it is, so I can plan around my usage limits.

RULE: Visual and layout change only. Do not change how any agent, the pipeline, test runs, push, packages, proposals, Hana, settings or the database work. All existing tests must pass. Work on the `3d-office` branch: first merge main into it and fix its typecheck errors.

GOAL: Replace the current screens with ONE full-screen, fully dynamic 3D office in a Japanese style, with a professional, premium UI. The whole app lives inside it: no separate chat page, no small table. I should feel like I walk into a real office.

1. THE BUILDING
- A full Japanese-style AI studio with rooms: entrance and reception (Maya), analysis room (Arjun), architecture studio with blueprints on the walls (Lena), build workshop with screens showing live n8n nodes (Kai), testing lab (Rosa), security room (Omar), library (Priya), proposal/meeting room (Leo), manager's office overlooking the floor (Sam), repair workshop (Hana).
- Warm wood floors and beams, shoji paper screens, a tea corner.
- Organised and in proportion: consistent desk sizes, even spacing, clear walkways, nothing oversized or overlapping, labels always readable.

2. GREENERY + TECH (a big part of the look, everywhere)
- Lots of plants blended with technology in every room: monitors framed by hanging plants, moss walls with small glowing status screens, vines running along cables, server racks topped with ferns, bonsai on desks, a living green wall behind the meeting table, an indoor zen garden with a small water feature.
- Tech glows softly through the greenery: holographic n8n node maps above Kai's workshop, soft LED strips under leaves, plant pots with tiny status lights.
- Gentle life: plants sway slowly, petals or leaves drift, steam rises from tea, light moves through paper screens. Subtle, never distracting.
- Colour: warm wood and rich greens as the base, with colourful sumi-e ink accents (sakura pink, matcha green, indigo, gold) and soft pastel highlights.

3. TIME, SEASONS AND DESIGN TOUCHES
- Real-time day cycle (Sydney time): soft dawn light early morning, bright natural daylight during the day, warm golden light at sunset, and a calm dark night with glowing paper lanterns, desk lamps and screen light. Change gradually, minute by minute, with the view through the windows (sky, sun, moon, stars) matching. Text and panels must stay easy to read at every time of day.
- Seasons the Japanese way, following Japan's calendar (not Sydney's): spring (March–May) with sakura in full bloom and petals drifting; summer (June–August) with deep green maples, wind chimes and paper fans; autumn (September–November) with red and gold momiji leaves falling; winter (December–February) with soft snow outside the windows, a warm kotatsu table in the tea corner and camellia flowers. Decorations change gradually across the season.
- Signature entrance: when the app opens, the camera glides in through a wooden torii-style entrance, past a small koi pond, into the office (skippable, and skipped automatically after the first time each day).
- Glass and paper: shoji screens mixed with glass walls showing soft glowing data, where "Japanese" meets "tech".
- One soft accent colour per agent, used in their room, cushion and light, so I know where I am instantly.
- Optional ambient sound (light rain, water, soft keyboard clicks, a wind chime when a job finishes), off by default, with a mute button.
- Delightful details: a cat sleeping near Hana's workshop, a bonsai in reception that grows a little each time a job is completed.

4. FULLY DYNAMIC (real data drives the scene)
- Agents move and act based on real job status: walk over when work is handed to them, type when working, celebrate when done, look worried on a problem.
- A job appears as a glowing folder carried from desk to desk through the pipeline.
- Wall screens show live data: active jobs, cost so far, Hana's status, recent n8n runs.
- Hana's workshop glows amber or red when she has open problems.

5. EVERYTHING INSIDE THE OFFICE
- Chat with Maya at the reception desk as a speech panel in the scene (voice button kept). Clicking any agent opens their panel beside them in 3D, with the same tabs and buttons as now.
- Jobs list: a board on the wall; click a job to focus the office on it.
- Settings, models and keys: in Sam's office cabinet.
- Approvals, test runs, push, downloads and proposals: shown as documents on the right desk, with the same buttons.
- Every current feature must still be reachable.

6. PROFESSIONAL UI / UX (chat and every panel)
- Overall: polished, premium product feel, like a top-tier SaaS app. One consistent design system: shared colours, spacing scale, font sizes, corner radius, shadows and icons across every screen. Washi-paper style cards with soft shadows and rounded corners, generous spacing, never cluttered.
- Typography: a clean modern font (e.g. Inter) for UI text, a subtle Japanese-inspired display font only for headings; clear hierarchy (title, section, body, caption); comfortable line length and spacing.
- Chat with Maya (and all agent chats):
  - Modern messaging layout: message bubbles with the agent's avatar and name, my messages on the right, timestamps, and grouped consecutive messages.
  - Typing indicator while an agent is thinking, and streaming text as the reply arrives.
  - Proper formatting inside messages: headings, lists, bold, code blocks with a copy button, and links.
  - A roomy input box that grows as I type, with Enter to send, Shift+Enter for a new line, a voice button, and suggested quick replies (e.g. "Approve", "Request changes").
  - Smooth auto-scroll, a "jump to latest" button, and clear empty states ("Tell Maya what you need…").
- Panels and cards: clean headers with the agent's name, role and status; tabs with clear active states; consistent buttons (primary, secondary, danger); helpful empty, loading (skeletons, not spinners) and error states with plain-English messages and a "what to do next" hint.
- Feedback: toast notifications for actions (job started, test passed, pushed to n8n), confirmation dialogs for risky actions, and subtle micro-animations on hover and click.
- Navigation: a slim top bar with the active job, client, cost so far and Hana's status; a command palette (Ctrl+K) to jump to any agent, job or setting; keyboard shortcuts listed in a help panel.
- Accessibility: good contrast in day and night lighting, visible focus outlines, keyboard navigation, screen-reader labels, and text that scales without breaking the layout.
- Responsive: works well on a laptop screen and on a large monitor; panels resize cleanly.

7. CHARACTERS (all 10, one consistent style)
- Papercraft / cut-paper look, but realistic: real, good-looking, expressive faces with natural adult proportions, detailed eyes, eyebrows and noses, varied hairstyles and skin tones. Washi-paper texture on skin, layered cut-paper hair, folded paper clothes with visible creases. Original, friendly, professional; not chibi or cartoon.
- Premium papercraft finish: soft, warm lighting with gentle shadows between the paper layers, slight depth so each layer of hair, face and clothes feels real, and a subtle paper grain. It should look like a high-end handcrafted paper diorama, never flat or clip-art.
- Clothes change gently with the season (light layers in summer, warm layers in winter).
- Role props: Maya (headset), Arjun (charts), Lena (blueprints), Kai (laptop with nodes), Rosa (checklist), Omar (security badge), Priya (notebook), Leo (folder), Sam (clipboard), Hana (small toolkit, calm and friendly).
- Idle animations: breathing, blinking, typing, sipping tea, watering a plant now and then; look up and smile when clicked. States: idle, working, done, problem.

8. CAMERA AND UX
- Smooth fly-through: overview of the whole floor, click a room to fly in, reset button. Drag to rotate, scroll to zoom.
- Large readable text, simple buttons, beginner-friendly. Respect "reduce motion". Must run smoothly on a normal Windows laptop.
- Keep the 2D office as a fallback, one click in settings, used automatically if 3D is slow.

9. PROCESS
- Work in small steps, explain in simple English, update docs/PROGRESS.md and commit after each step.
- After Phase A, show me screenshots (including a day, night and one seasonal view, plus before/after of the chat and one agent panel) and wait for my feedback.
