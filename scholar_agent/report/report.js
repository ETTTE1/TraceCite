(() => {
  "use strict";
  const one = (selector) => document.querySelector(selector);
  const all = (selector) => [...document.querySelectorAll(selector)];
  const rows = all(".record");
  const index = one('[data-section="index"]');
  const search = index.querySelector('input[type="search"]');
  const kind = one('select[name="kind"]');
  const paper = one('select[name="paper"]');
  const prev = one(".prev");
  const next = one(".next");
  const output = index.querySelector("output");
  const pageSize = 8;
  let page = 0;
  const normalize = value => value.normalize("NFKC").trim().toLocaleLowerCase();
  const corpus = new Map(rows.map(row => [row, normalize(row.textContent)]));

  function update(start = 0) {
    const term = normalize(search.value);
    const matches = rows.filter(row =>
      (!kind.value || row.dataset.tags.split(" ").includes(kind.value)) &&
      (!paper.value || row.dataset.work === paper.value) &&
      (!term || corpus.get(row).includes(term))
    );
    page = Math.max(0, Math.min(start, Math.ceil(matches.length / pageSize) - 1));
    const first = page * pageSize;
    const visible = matches.slice(first, first + pageSize);
    for (const row of rows) row.hidden = !visible.includes(row);
    prev.disabled = !page;
    next.disabled = first + pageSize >= matches.length;
    output.value = matches.length
      ? (first + 1) + "–" + (first + visible.length) + " / " + matches.length + " 条"
      : "当前条件下没有记录";
  }

  function jump(target) {
    target.tabIndex = -1;
    target.focus({preventScroll: true});
    target.scrollIntoView({block: "start"});
  }

  function setupProjects(browser) {
    const form = browser.querySelector(".project-filters");
    const fields = form.elements;
    const list = browser.querySelector(".project-items");
    const projects = [...list.children].map(node => ({
      node, data:node.dataset, name:normalize(node.dataset.name),
      targets:JSON.parse(node.dataset.targets), origins:node.dataset.origin.split(" "),
    }));
    const previousPage = browser.querySelector(".project-prev");
    const nextPage = browser.querySelector(".project-next");
    const info = browser.querySelector("output");
    const size = 6;
    let current = 0;

    function render(start = 0) {
      const term = normalize(fields.project.value);
      const metric = fields.metric.value;
      const minimum = fields.minimum.valueAsNumber;
      const derivative = fields.derived.value;
      const order = fields.order.value;
      const matches = projects.filter(({data, name, targets, origins}) =>
        name.includes(term) &&
        (!fields.platform.value || data.platform === fields.platform.value) &&
        (!fields.resource.value || data.resource === fields.resource.value) &&
        (!fields.origin.value || origins.includes(fields.origin.value)) &&
        (!fields.attribution.value || data.attribution === fields.attribution.value) &&
        (!fields.target.value || targets.includes(fields.target.value)) &&
        (!derivative || data.derived === derivative || (derivative === "found" && data.derived === "partial")) &&
        fields.minimum.validity.valid && (Number.isNaN(minimum) || Number(data[metric]) >= minimum)
      );
      if (order === "name") matches.sort((a, b) => a.name.localeCompare(b.name));
      else if (order === "date") matches.sort((a, b) => b.data.date.localeCompare(a.data.date));
      else if (order) matches.sort((a, b) => Number(b.data[order] ?? -1) - Number(a.data[order] ?? -1));
      current = Math.max(0, Math.min(start, Math.ceil(matches.length / size) - 1));
      const first = current * size;
      const visible = matches.slice(first, first + size);
      list.replaceChildren(...visible.map(item => item.node));
      previousPage.disabled = !current;
      nextPage.disabled = first + size >= matches.length;
      info.value = !fields.minimum.validity.valid ? "最低数值请填写非负整数"
        : matches.length ? (first + 1) + "–" + (first + visible.length) + " / " + matches.length + " 项"
        : "没有符合条件的资源";
    }

    form.addEventListener("submit", event => event.preventDefault());
    form.addEventListener("input", event => {
      if (event.target === fields.platform && fields.platform.value) {
        fields.metric.value = fields.platform.value === "github" ? "stars" : "downloads";
      }
      render();
    });
    browser.querySelector(".project-clear").addEventListener("click", () => {
      form.reset();
      render();
      fields.project.focus();
    });
    previousPage.addEventListener("click", () => render(current - 1));
    nextPage.addEventListener("click", () => render(current + 1));
    render();
  }

  function reset(kindValue = "", paperValue = "") {
    search.value = "";
    kind.value = kindValue;
    paper.value = paperValue;
  }

  function reveal() {
    const row = document.getElementById(location.hash.slice(1));
    if (!row || !rows.includes(row)) return;
    reset();
    update(Math.floor(rows.indexOf(row) / pageSize));
    row.open = true;
    jump(row);
  }

  function changePage(n) {
    update(n);
    jump(index);
  }

  all("[data-go]").forEach(button => button.addEventListener("click", () => {
    jump(one('[data-section="' + button.dataset.go + '"]'));
  }));
  all("[data-kind],[data-paper]").forEach(button => button.addEventListener("click", () => {
    reset(button.dataset.kind, button.dataset.paper);
    changePage(0);
  }));
  all("a.ref").forEach(anchor => anchor.addEventListener("click", () => {
    if (anchor.hash === location.hash) reveal();
  }));
  const projects = one(".project-browser");
  if (projects) setupProjects(projects);
  one(".clear").addEventListener("click", () => {
    reset();
    update();
    search.focus();
  });
  search.addEventListener("input", () => update());
  for (const select of [kind, paper]) select.addEventListener("change", () => update());
  prev.addEventListener("click", () => changePage(page - 1));
  next.addEventListener("click", () => changePage(page + 1));
  one(".print").addEventListener("click", () => window.print());
  window.addEventListener("hashchange", reveal);
  let closed = [];
  window.addEventListener("beforeprint", () => {
    closed = rows.filter(row => row.classList.contains("positive") && !row.open);
    closed.forEach(row => row.open = true);
  });
  window.addEventListener("afterprint", () => {
    closed.forEach(row => row.open = false);
    closed = [];
  });
  document.documentElement.classList.add("enhanced");
  update();
  reveal();
})();
