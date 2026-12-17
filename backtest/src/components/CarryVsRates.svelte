<script lang="ts">
  // The P/L split into carry and roll-down against rate moves (plus funding and costs), for
  // each side of the split. The library prices both from the same repricing, so the parts add
  // up exactly: P/L = carry and roll-down + rate moves − funding − costs.
  import { signedMoney } from "../lib/format.ts";
  import { contributions, type Num } from "../lib/results.ts";

  interface Props {
    periods: { name: string; parts: [string, Num][] }[];
  }

  let { periods }: Props = $props();

  const rows = $derived(periods.map((p) => ({ name: p.name, parts: contributions(p.parts) })));
  const largest = $derived(Math.max(1, ...rows.flatMap((r) => r.parts.map((q) => Math.abs(q.value ?? 0)))));
</script>

<div class="parts">
  {#each rows as period (period.name)}
    <section>
      <h4 class="k">{period.name}</h4>
      <table>
        <tbody>
          {#each period.parts as part (part.name)}
            <tr>
              <th scope="row">{part.label}</th>
              <td class="num" class:pos={(part.value ?? 0) > 0} class:neg={(part.value ?? 0) < 0}>
                {part.value === null ? "n/a" : signedMoney(part.value)}
              </td>
              <td class="barcell" aria-hidden="true">
                {#if part.value !== null}
                  <span class="bar" class:negative={part.value < 0} style="width: {(Math.abs(part.value) / largest) * 50}%"></span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  {/each}
  <p class="note">
    Each part is shown as what it added to the P/L, so they add up to it: funding and costs are paid, and show as losses
    (funding can show as a gain when a short position earns it). Carry and roll-down is what the positions earn from time passing
    on an unchanged curve; rate moves, what the yield changes did to them.
  </p>
</div>

<style>
  .parts {
    display: grid;
    gap: 16px;
  }
  h4 {
    margin: 0 0 4px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13.5px;
  }
  th {
    text-align: left;
    font-weight: 400;
    width: 30%;
    padding: 3px 10px 3px 0;
  }
  td.num {
    text-align: right;
    width: 18%;
    padding-right: 14px;
  }
  .barcell {
    position: relative;
    height: 18px;
  }
  .barcell::before {
    content: "";
    position: absolute;
    left: 50%;
    top: 2px;
    bottom: 2px;
    border-left: 1px solid var(--zero);
  }
  .bar {
    position: absolute;
    left: 50%;
    top: 4px;
    height: 10px;
    background: var(--profit);
  }
  .bar.negative {
    left: auto;
    right: 50%;
    background: var(--loss);
  }
  .note {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
</style>
