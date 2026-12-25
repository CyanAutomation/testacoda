import {
  filterProjects,
  loadSnapshot,
  type PortfolioRepository,
  type PortfolioSnapshot,
  type ProjectMetrics
} from "./data.ts";
import {
  bindGalleryArrowNavigation,
  createMetricTile,
  createProjectCard,
  ProjectNavigation,
  resolveSelectedProjectId
} from "./components.ts";
import { createElement } from "./ui.ts";
import {
  diagramFallbackMarkup,
  languagePresentation,
  metricsPresentation,
  repositoryPresentation,
  swipeDirection,
  visualMarkup
} from "./presentation.ts";

interface Repository extends PortfolioRepository {
  category?: string;
}

interface RepositoryTree {
  sha?: string;
  tree?: Array<{ path: string; type: string }>;
}

type DisplayMetrics = ProjectMetrics & { noRelease?: boolean; errors?: string[] };

const OWNER = "CyanAutomation";
const priority = [
  "kaseki-agent", "matmetrics", "tako-bako", "judokon", "gogomio", "budokon",
  "judokon-2600", "yokaiba", "merm8-splash", "merm8", "crudmapper"
];
const groups: Record<string, string> = {
  "kaseki-agent": "AUTOMATION / DEVELOPER TOOLS",
  matmetrics: "JUDO / TRAINING",
  judokon: "JUDO / CARD GAME",
  "judokon-2600": "JUDO / TERMINAL GAME",
  "tako-bako": "JUDO / LOGIC PUZZLES",
  yokaiba: "JUDO / PUZZLE API",
  budokon: "JUDO / DATA API",
  gogomio: "HARDWARE / CAMERA STREAMING",
  motioninocean: "HARDWARE / CAMERA STREAMING"
};

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing portfolio element #${id}`);
  return element as T;
};

let repos: Repository[] = [];
let allRepos: Repository[] = [];
let trees: Record<string, RepositoryTree> = {};
let snapshot: PortfolioSnapshot | null = null;
let index = 0;
let serial = 0;
let touch: [number, number] | null = null;
const projectNavigation = new ProjectNavigation($("project-nav"), selectProjectById);
const metricTiles = {
  loc: createMetricTile(document, "SOURCE LINES", "—", "Not yet measured"),
  release: createMetricTile(document, "LATEST RELEASE", "—", "Checking GitHub"),
  tests: createMetricTile(document, "TEST DECLARATIONS", "—", "Source scan estimate")
};
$("metrics").append(...Object.values(metricTiles).map((tile) => tile.element));

function sort(list: Repository[]): Repository[] {
  return list
    .filter((repo) => !repo.private && repo.owner?.login === OWNER)
    .sort((a, b) => {
      const aPriority = priority.indexOf(a.name);
      const bPriority = priority.indexOf(b.name);
      return (aPriority < 0 ? 100 : aPriority) - (bPriority < 0 ? 100 : bPriority) ||
        a.name.localeCompare(b.name);
    });
}

function paintNav(): void {
  projectNavigation.render(
    repos.map((repo) => ({ id: repo.name, label: repo.name })),
    repos[index]?.name || null
  );
  $("total").textContent = `${repos.length} PUBLIC REPOSITORIES`;
}

function visual(repo: Repository): void {
  const tree = trees[repo.name];
  $("visual").innerHTML = visualMarkup(repo, tree, index);

  const imageElement = $("visual").querySelector("img");
  if (imageElement) {
    imageElement.onerror = () => {
      const wrapper = imageElement.closest(".screenshot-wrap");
      if (wrapper) wrapper.outerHTML = diagramFallbackMarkup(repo, tree);
      const caption = $("visual").querySelector(".visual-caption span");
      if (caption) caption.textContent = "PROJECT STRUCTURE";
    };
  }
}

function languagePaint(languages: Record<string, number> | null | undefined, repo: Repository): void {
  const presentation = languagePresentation(languages, repo);
  $("language-bar").innerHTML = presentation.bar;
  $("language-list").innerHTML = presentation.list;
  $("langnote").textContent = presentation.note;
}

function showMetrics(metrics: DisplayMetrics, repo: Repository): void {
  const presentation = metricsPresentation(metrics);
  metricTiles.loc.update(presentation.loc, presentation.locNote);
  metricTiles.tests.update(presentation.tests, presentation.testNote);
  metricTiles.release.update(presentation.release, presentation.releaseNote);
  languagePaint(metrics.languages, repo);
  $("metricstatus").textContent = (metrics.pushed_at && repo.pushed_at && metrics.pushed_at !== repo.pushed_at
    ? "Newer changes await a scan. " : "") + presentation.status;
}

async function getMetrics(repo: Repository): Promise<DisplayMetrics> {
  const metrics = snapshot?.projects?.[repo.name];
  if (!metrics) {
    return {
      time: Date.now(),
      loc: null,
      tests: null,
      scanned: 0,
      testfiles: null,
      errors: ["Metrics pending next scheduled refresh."]
    };
  }
  trees[repo.name] = {
    sha: metrics.sha,
    tree: (metrics.paths || []).map((path) => ({ path, type: "blob" }))
  };
  return { ...metrics, noRelease: !metrics.release };
}

async function render(): Promise<void> {
  if (!repos.length) {
    $("title").textContent = "No public projects found";
    return;
  }
  const renderSerial = ++serial;
  const repo = repos[index];
  paintRepository(repo);
  showMetricsLoading();
  const metrics = await getMetrics(repo);
  if (renderSerial === serial) {
    showMetrics(metrics, repo);
    visual(repo);
  }
}

function paintRepository(repo: Repository): void {
  const presentation = repositoryPresentation(repo, index, repos.length, groups[repo.name]);
  paintRepositoryDetails(presentation);
  paintRepositoryLinks(presentation);
  visual(repo);
  languagePaint(null, repo);
}

function paintRepositoryDetails(presentation: ReturnType<typeof repositoryPresentation>): void {
  paintNav();
  $("category").textContent = presentation.category;
  $("position").textContent = presentation.position;
  $("title").textContent = presentation.title;
  $("description").textContent = presentation.description;
  $("archived").textContent = presentation.archived;
  $("topics").innerHTML = presentation.topics;
}

function paintRepositoryLinks(presentation: ReturnType<typeof repositoryPresentation>): void {
  $("source").setAttribute("href", presentation.sourceUrl);
  const live = $("live");
  live.hidden = presentation.liveHidden;
  if (presentation.liveUrl) live.setAttribute("href", presentation.liveUrl);
}

function showMetricsLoading(): void {
  metricTiles.loc.update("—", "Measuring source…");
  metricTiles.tests.update("—", "Scanning declarations…");
  metricTiles.release.update("—", "Checking GitHub");
  $("metricstatus").textContent = "Loading shared project metrics…";
}

function move(delta: number): void {
  if (!repos.length) return;
  index = (index + delta + repos.length) % repos.length;
  void render();
}

function selectProjectById(projectId: string): void {
  const selectedIndex = repos.findIndex((repo) => repo.name === projectId);
  if (selectedIndex < 0) return;
  index = selectedIndex;
  void render();
}

$("prev").onclick = () => move(-1);
$("next").onclick = () => move(1);
bindGalleryArrowNavigation($("gallery"), move);
function selectProjectFromEvent(event: Event): boolean {
  const target = event.target;
  if (!target || typeof target !== "object" || !("closest" in target)) return false;
  const button = (target as Element).closest<HTMLButtonElement>("button[data-project-id]");
  if (!button?.dataset.projectId) return false;
  selectProjectById(button.dataset.projectId);
  return true;
}

$("stage").addEventListener("touchstart", (event) => {
  const touchEvent = event as TouchEvent;
  const firstTouch = touchEvent.changedTouches[0];
  if (firstTouch) touch = [firstTouch.clientX, firstTouch.clientY];
}, { passive: true });
$("stage").addEventListener("touchend", (event) => {
  const touchEvent = event as TouchEvent;
  const firstTouch = touchEvent.changedTouches[0];
  if (!touch || !firstTouch) return;
  const direction = swipeDirection(touch, [firstTouch.clientX, firstTouch.clientY]);
  if (direction) move(direction);
  touch = null;
}, { passive: true });

function paintGrid(): void {
  $("grid").replaceChildren(...repos.map((repo) => createProjectCard(document, {
    id: repo.name,
    category: repo.category || "SOFTWARE / EXPERIMENTS",
    title: repo.name,
    description: repo.description || "A public software project by CyanAutomation."
  })));
}

function applyFilters(): void {
  const selectedName = repos[index]?.name;
  repos = filterProjects(allRepos, $<HTMLInputElement>("search").value, $<HTMLSelectElement>("filter").value);
  const nextSelectedName = resolveSelectedProjectId(repos.map((repo) => repo.name), selectedName);
  index = nextSelectedName ? repos.findIndex((repo) => repo.name === nextSelectedName) : 0;
  $("empty").hidden = Boolean(repos.length);
  $("empty").textContent = allRepos.length
    ? "No projects match your search."
    : "No project data is available.";
  $("gallery").hidden = !repos.length;
  paintGrid();
  paintNav();
  if (repos.length) void render();
}

$("grid").onclick = (event) => {
  if (selectProjectFromEvent(event)) $("gallery").scrollIntoView({ behavior: "smooth", block: "start" });
};
$("search").oninput = applyFilters;
$("filter").onchange = applyFilters;

async function refresh(): Promise<void> {
  const refreshButton = $<HTMLButtonElement>("refresh");
  refreshButton.disabled = true;
  try {
    const result = await loadSnapshot(fetch, allRepos);
    if (result.snapshot) snapshot = result.snapshot;
    allRepos = sort(result.repos).map((repo) => ({
      ...repo,
      category: groups[repo.name] || "SOFTWARE / EXPERIMENTS"
    }));
    $("sync").textContent = result.message;
  } finally {
    const select = $<HTMLSelectElement>("filter");
    const value = select.value;
    const categories = [...new Set(allRepos.map((repo) => repo.category || "SOFTWARE / EXPERIMENTS"))].sort();
    const options = ["", ...categories].map((category) => {
      const option = createElement(document, "option", { text: category || "All categories" });
      option.value = category;
      return option;
    });
    select.replaceChildren(...options);
    select.value = value;
    applyFilters();
    refreshButton.disabled = false;
  }
}

$("refresh").onclick = () => { void refresh(); };
void refresh();

