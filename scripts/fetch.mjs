// Fetches your GitHub year (public + private) and writes site/data.json
// Needs: GH_TOKEN (classic PAT with `repo` + `read:user`, or fine-grained with
// "All repositories" → Contents: read, Metadata: read).
// Optional: WRAPPED_YEAR (default: current year), WRAPPED_TZ (default: Africa/Lagos)

import { writeFile, mkdir } from "node:fs/promises";

const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) {
  console.error("GH_TOKEN is not set");
  process.exit(1);
}
const YEAR = Number(process.env.WRAPPED_YEAR || new Date().getUTCFullYear());
const TZ = process.env.WRAPPED_TZ || "Africa/Lagos";
const FROM = `${YEAR}-01-01T00:00:00Z`;
const TO = `${YEAR}-12-31T23:59:59Z`;
const OUT = process.env.WRAPPED_OUT || "site/data.json";
const HISTORY_REPOS = 15; // repos scanned commit-by-commit for time-of-day stats
const HISTORY_MAX = 1000; // max commits read per repo

async function gql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "my-git-wrapped",
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) {
    throw new Error(JSON.stringify(json.errors || json, null, 2));
  }
  return json.data;
}

const MAIN = `
query($from: DateTime!, $to: DateTime!) {
  viewer {
    id login name avatarUrl url createdAt
    followers { totalCount }
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      totalRepositoryContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
      commitContributionsByRepository(maxRepositories: 100) {
        contributions { totalCount }
        repository {
          nameWithOwner name isPrivate url description stargazerCount
          primaryLanguage { name color }
          languages(first: 10, orderBy: {field: SIZE, direction: DESC}) {
            edges { size node { name color } }
          }
        }
      }
      pullRequestContributionsByRepository(maxRepositories: 100) {
        contributions { totalCount }
        repository { nameWithOwner }
      }
    }
  }
}`;

const HISTORY = `
query($owner: String!, $name: String!, $author: ID!, $since: GitTimestamp!, $until: GitTimestamp!, $after: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef {
      target {
        ... on Commit {
          history(first: 100, after: $after, since: $since, until: $until, author: {id: $author}) {
            totalCount
            pageInfo { hasNextPage endCursor }
            nodes { committedDate additions deletions abbreviatedOid messageHeadline }
          }
        }
      }
    }
  }
}`;

// GitHub often leaves private-repo commits out of contributionsCollection,
// so private repos are also listed directly and counted from commit history.
// shortcut: first 100 private repos only, add pagination if you have more.
const PRIVATE = `
query {
  viewer {
    repositories(first: 100, privacy: PRIVATE, ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER], orderBy: {field: PUSHED_AT, direction: DESC}) {
      nodes {
        nameWithOwner name isPrivate url description stargazerCount pushedAt
        primaryLanguage { name color }
        languages(first: 10, orderBy: {field: SIZE, direction: DESC}) {
          edges { size node { name color } }
        }
      }
    }
  }
}`;

// Your commits on a repo's default branch this year (first HISTORY_MAX), cached.
const historyCache = new Map();
async function readHistory(fullName, author) {
  if (historyCache.has(fullName)) return historyCache.get(fullName);
  const [owner, name] = fullName.split("/");
  let after = null, total = 0;
  const nodes = [];
  do {
    const data = await gql(HISTORY, { owner, name, author, since: FROM, until: TO, after });
    const h = data.repository?.defaultBranchRef?.target?.history;
    if (!h) break;
    total = h.totalCount;
    nodes.push(...h.nodes);
    after = h.pageInfo.hasNextPage ? h.pageInfo.endCursor : null;
  } while (after && nodes.length < HISTORY_MAX);
  const result = { total, nodes };
  historyCache.set(fullName, result);
  return result;
}

const localDate = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso));

function localParts(iso) {
  const d = new Date(iso);
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, hour: "2-digit", hourCycle: "h23", weekday: "short",
  });
  const parts = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  return { hour: Number(parts.hour), weekday: parts.weekday };
}

function streaks(days) {
  const today = new Date().toISOString().slice(0, 10);
  const past = days.filter((d) => d.date <= today);
  let longest = { length: 0, start: null, end: null };
  let run = 0, runStart = null;
  for (const d of past) {
    if (d.count > 0) {
      if (run === 0) runStart = d.date;
      run++;
      if (run > longest.length) longest = { length: run, start: runStart, end: d.date };
    } else run = 0;
  }
  // current streak: count back from today (today may still be empty)
  let current = 0;
  for (let i = past.length - 1; i >= 0; i--) {
    if (past[i].count > 0) current++;
    else if (i === past.length - 1) continue;
    else break;
  }
  return { longest, current };
}

async function main() {
  const { viewer } = await gql(MAIN, { from: FROM, to: TO });
  const cc = viewer.contributionsCollection;

  const days = cc.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount }))
    .filter((d) => d.date.startsWith(String(YEAR)));

  const toRepo = (repo, commits) => ({
    name: repo.name,
    fullName: repo.nameWithOwner,
    url: repo.url,
    description: repo.description,
    private: repo.isPrivate,
    stars: repo.stargazerCount,
    language: repo.primaryLanguage,
    commits,
    _langs: repo.languages.edges,
  });
  const repos = cc.commitContributionsByRepository.map((r) =>
    toRepo(r.repository, r.contributions.totalCount)
  );

  // Private repos GitHub didn't count: add their commits to repos, days and totals
  const known = new Set(repos.map((r) => r.fullName));
  const { viewer: pv } = await gql(PRIVATE);
  let extraCommits = 0;
  for (const repo of pv.repositories.nodes) {
    if (known.has(repo.nameWithOwner) || repo.pushedAt < FROM) continue;
    let h;
    try {
      h = await readHistory(repo.nameWithOwner, viewer.id);
    } catch (e) {
      console.error(`Skipped private repo ${repo.nameWithOwner}: ${e.message.slice(0, 200)}`);
      continue;
    }
    if (!h.total) continue;
    repos.push(toRepo(repo, h.total));
    extraCommits += h.total;
    // shortcut: daily counts only cover the first HISTORY_MAX commits per repo
    for (const c of h.nodes) {
      const day = days.find((d) => d.date === localDate(c.committedDate));
      if (day) day.count++;
    }
  }
  repos.sort((a, b) => b.commits - a.commits);

  // Languages: each repo's language mix, weighted by your commits there
  const langMap = {};
  for (const r of repos) {
    const total = r._langs.reduce((s, e) => s + e.size, 0);
    if (!total) continue;
    for (const e of r._langs) {
      const k = e.node.name;
      langMap[k] ??= { name: k, color: e.node.color || "#888", score: 0 };
      langMap[k].score += (e.size / total) * r.commits;
    }
  }
  const langTotal = Object.values(langMap).reduce((s, l) => s + l.score, 0) || 1;
  const languages = Object.values(langMap)
    .map((l) => ({ name: l.name, color: l.color, share: l.score / langTotal }))
    .sort((a, b) => b.share - a.share)
    .slice(0, 8);

  // Commit-level detail for top repos (time of day, lines changed)
  const hours = Array(24).fill(0);
  const weekdays = { Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0, Sun: 0 };
  let additions = 0, deletions = 0, scanned = 0;
  for (const r of repos.slice(0, HISTORY_REPOS)) {
    try {
      const h = await readHistory(r.fullName, viewer.id);
      for (const c of h.nodes) {
        const { hour, weekday } = localParts(c.committedDate);
        hours[hour]++;
        weekdays[weekday]++;
        additions += c.additions;
        deletions += c.deletions;
        scanned++;
      }
    } catch (e) {
      console.error(`Skipped history for ${r.fullName}: ${e.message.slice(0, 200)}`);
    }
  }

  // Latest commit messages for the pixel README monitor, public repos only
  const privateNames = new Set(repos.filter((r) => r.private).map((r) => r.fullName));
  const recent = [...historyCache]
    .filter(([name]) => !privateNames.has(name))
    .flatMap(([name, h]) => h.nodes.map((c) => ({ repo: name.split("/")[1], sha: c.abbreviatedOid, message: c.messageHeadline, date: c.committedDate })))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 20);

  const byMonth = Array(12).fill(0);
  for (const d of days) byMonth[Number(d.date.slice(5, 7)) - 1] += d.count;
  const busiestDay = days.reduce((a, b) => (b.count > a.count ? b : a), { count: 0 });
  const activeDays = days.filter((d) => d.count > 0).length;

  const data = {
    year: YEAR,
    timezone: TZ,
    generatedAt: new Date().toISOString(),
    user: {
      login: viewer.login, name: viewer.name, avatarUrl: viewer.avatarUrl,
      url: viewer.url, followers: viewer.followers.totalCount,
    },
    totals: {
      contributions: cc.contributionCalendar.totalContributions + extraCommits,
      commits: cc.totalCommitContributions + extraCommits,
      pullRequests: cc.totalPullRequestContributions,
      reviews: cc.totalPullRequestReviewContributions,
      issues: cc.totalIssueContributions,
      newRepos: cc.totalRepositoryContributions,
      reposTouched: repos.length,
      privateRepos: repos.filter((r) => r.private).length,
      privateCommits: repos.filter((r) => r.private).reduce((s, r) => s + r.commits, 0),
      activeDays,
      additions, deletions, commitsScanned: scanned,
    },
    streaks: streaks(days),
    busiestDay,
    byMonth,
    hours,
    weekdays,
    languages,
    recent,
    repos: repos.slice(0, 10).map(({ _langs, ...r }) => r),
    days,
  };

  await mkdir(OUT.split("/").slice(0, -1).join("/") || ".", { recursive: true });
  await writeFile(OUT, JSON.stringify(data, null, 2));
  console.log(
    `Wrote ${OUT}: ${data.totals.contributions} contributions, ` +
      `${data.totals.commits} commits across ${repos.length} repos ` +
      `(${data.totals.privateRepos} private).`
  );
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
