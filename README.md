# Firebreak

An interactive wildfire spread simulator that searches for the best places to put firebreaks.

Wind, slope and fuel drive the fire. You get a limited length of firebreak. Draw your own, or let the search find a plan, then see both tested on fires neither has seen.

![The search result on map 5](docs/2-search-result.jpg)

## Run it

Open `index.html` in a browser. There is nothing to install or build.

- **Start fire**: click the map. **Play** shows the fire growing over 4 hours.
- **Draw break**, **Erase**, **Paint fuel**: drag on the map.
- **Find the best places**: runs the search, usually 10 to 30 seconds.
- **Test my breaks**: scores the breaks you drew.

## How it works

**Spread rate.** Each 30 m cell gets a head-fire spread rate from the Rothermel (1972) surface fire model with Albini's (1976) adjustments, using Anderson's 13 fuel models. In short:

$$R = \frac{I_R\,\xi\,(1 + \phi_w + \phi_s)}{\rho_b\,\varepsilon\,Q_{ig}}$$

Heat released by the burning fuel is on top, and the heat needed to ignite the next fuel is on the bottom. Wind ($\phi_w$) and slope ($\phi_s$) are added as vectors.

**Shape.** In each cell the fire grows as an ellipse that stretches as the effective wind rises, with the start point at the rear focus:

$$R(\theta) = R\,\frac{1 - e}{1 - e\cos\theta}$$

**Growth.** The arrival time at a cell is the fastest route the fire can take to it (minimum travel time, after Finney 2002), found with Dijkstra's algorithm. Each cell links to 48 neighbours, and each link is timed piece by piece through the cells it crosses. A link is cut if it touches a break cell even at a corner, so fire cannot slip through diagonally.

**Search** (`js/optimizer.js`).
1. Draw 24 possible fires with varied wind speed, wind direction and starting point.
2. Trace the fastest path from each fire to every home it reaches, and find where those paths bunch up.
3. Propose breaks across the busiest paths, burn the fires against each one, and keep the best. Repeat until the length is spent. If a simple layout does better, start from that instead.
4. Revisit each piece once and move it if there is now a better place.

## Does it work?

**The science checks** (`tests/tests.html` in a browser, or `node tests/tests.js`): 14 of 14 pass.

| Check | Result |
|---|---|
| Spread rate against Anderson (1982), 13 models | 8.1% mean error. Models 5 and 7 are the worst, at 20% low and 30% high |
| Flame length against Anderson (1982), 13 models | 4.1% mean error, 11% worst |
| Fire shape against the exact ellipse | 0.2 to 0.8% late on average, 3.1% worst |
| Closed breaks, 40 random loops | no leaks |

**The search** (`node tests/benchmark.js 12 60 30 240 24 201`): 12 generated maps, 1.8 km of break, 30 mi/h wind, and 60 test fires per map that the search never saw. The method was fixed before these 12 maps were run.

| Plan, same length | Homes reached, average | Change |
|---|---|---|
| No breaks | 34.6 | |
| Random breaks | 34.0 | -1.6% |
| Arcs beside each neighbourhood | 28.6 | -17.4% |
| Straight line upwind | 28.2 | -18.3% |
| **Search** | **22.9** | **-33.9%** |

The search does not always win. The straight line did better on maps 204, 207 and 208, and the arcs did better on 206 and 208. Every map's numbers are in [`docs/benchmark.json`](docs/benchmark.json).

## Limits

**This is a learning tool. Do not use it to plan for a real fire.**

- Surface fire only: no crown fire, no embers jumping a break, no wind made by the fire itself.
- A break always holds here. Real breaks can fail.
- Weather stays constant during a fire, and nobody fights it.
- The landscapes, homes and fires are computer-generated, not real places. Results on real terrain could differ.
- Break length counts 30 m per cleared cell, so diagonal breaks are up to 41% longer than the figure shown.
- Timber is assumed to have a canopy 50 ft tall with 50% cover, which slows the wind near the ground.

## Data sources

- Fuel loads, depths, extinction moistures and the published test values come from Anderson (1982).
- Surface-area-to-volume ratios are not in Anderson's table. They were read from two open-source projects, [pyretechnics](https://github.com/pyregence/pyretechnics) and [behave](https://github.com/firelab/behave), which agree except for the live fuel in model 7 (1550 and 1500 per foot; this project uses 1550). Only these constants were used, not their code.
- No libraries are used.

## References

- Albini, F. A. (1976). Estimating wildfire behavior and effects. USDA Forest Service INT-GTR-30.
- Anderson, H. E. (1982). [Aids to determining fuel models for estimating fire behavior](https://research.fs.usda.gov/treesearch/6447). INT-GTR-122.
- Andrews, P. L. (2018). [The Rothermel surface fire spread model and associated developments](https://research.fs.usda.gov/treesearch/55928). RMRS-GTR-371.
- Finney, M. A. (2002). Fire growth using minimum travel time methods. Canadian Journal of Forest Research 32(8), 1420-1424.
- Rothermel, R. C. (1972). A mathematical model for predicting fire spread in wildland fuels. INT-115.

## AI disclosure

Built with Claude (Anthropic), which wrote the simulation code, the tests and the first draft of this documentation. The project idea was chosen by the student author.
