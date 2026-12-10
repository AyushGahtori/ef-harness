import { describe, expect, it } from "vitest";
import {
  DEFAULT_REEF_VIEW,
  REEF_VIEW_IDS,
  ReefViewStore,
  browserReefViewStorage,
  isReefViewId,
  readReefView,
  reefViewForKey,
  reefViewStorageKey,
  writeReefView,
  type ReefViewStorage,
} from "../../src/swarm/reefViews.js";

/** An in-memory `Storage` double; `throws` makes every call fail the way a full quota or privacy mode does. */
function memoryStorage(initial: Record<string, string> = {}, throws = false): ReefViewStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      if (throws) throw new Error("storage unavailable");
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      if (throws) throw new Error("quota exceeded");
      data.set(key, value);
    },
  };
}

describe("reef views: keyboard rules", () => {
  it("lists the four views in the order Reef, Swarm, Office, Board", () => {
    expect([...REEF_VIEW_IDS]).toEqual(["reef", "swarm", "office", "board"]);
    expect(DEFAULT_REEF_VIEW).toBe("reef");
  });

  it("ArrowRight moves to the next view and wraps from Board to Reef", () => {
    expect(reefViewForKey("reef", "ArrowRight")).toBe("swarm");
    expect(reefViewForKey("swarm", "ArrowRight")).toBe("office");
    expect(reefViewForKey("office", "ArrowRight")).toBe("board");
    expect(reefViewForKey("board", "ArrowRight")).toBe("reef");
  });

  it("ArrowLeft moves to the previous view and wraps from Reef to Board", () => {
    expect(reefViewForKey("board", "ArrowLeft")).toBe("office");
    expect(reefViewForKey("office", "ArrowLeft")).toBe("swarm");
    expect(reefViewForKey("swarm", "ArrowLeft")).toBe("reef");
    expect(reefViewForKey("reef", "ArrowLeft")).toBe("board");
  });

  it("Home goes to the first view and End to the last, from any view", () => {
    for (const from of REEF_VIEW_IDS) {
      expect(reefViewForKey(from, "Home")).toBe("reef");
      expect(reefViewForKey(from, "End")).toBe("board");
    }
  });

  it("returns null for keys that are not tab keys, so they are not swallowed", () => {
    for (const key of ["ArrowUp", "ArrowDown", "Enter", " ", "a", "Tab", "PageDown"]) {
      expect(reefViewForKey("swarm", key)).toBeNull();
    }
  });

  it("recognises only the four view ids as views", () => {
    expect(REEF_VIEW_IDS.every((id) => isReefViewId(id))).toBe(true);
    for (const junk of ["", "REEF", "reef ", "tab:reef", null, undefined, 3, {}]) {
      expect(isReefViewId(junk)).toBe(false);
    }
  });
});

describe("reef views: persistence per project", () => {
  it("keys the stored view by project id", () => {
    expect(reefViewStorageKey("proj-reef")).toBe("ef-harness.reef-view.proj-reef");
  });

  it("reads the default for a project never seen", () => {
    expect(readReefView(memoryStorage(), "proj-reef")).toBe("reef");
  });

  it("reads back the view last written for that project", () => {
    const storage = memoryStorage();
    writeReefView(storage, "proj-a", "board");
    expect(readReefView(storage, "proj-a")).toBe("board");
  });

  it("keeps each project's view separate", () => {
    const storage = memoryStorage();
    writeReefView(storage, "proj-a", "office");
    writeReefView(storage, "proj-b", "swarm");
    expect(readReefView(storage, "proj-a")).toBe("office");
    expect(readReefView(storage, "proj-b")).toBe("swarm");
    expect(readReefView(storage, "proj-c")).toBe("reef");
  });

  it("falls back to the default for a stored value that is not a view", () => {
    const storage = memoryStorage({ [reefViewStorageKey("proj-a")]: "not-a-view" });
    expect(readReefView(storage, "proj-a")).toBe("reef");
  });

  it("falls back to the default when storage throws on read", () => {
    expect(readReefView(memoryStorage({}, true), "proj-a")).toBe("reef");
  });

  it("does not throw when storage throws on write", () => {
    expect(() => writeReefView(memoryStorage({}, true), "proj-a", "board")).not.toThrow();
  });

  it("with no storage or no project, reads the default and writes nothing", () => {
    const storage = memoryStorage();
    expect(readReefView(null, "proj-a")).toBe("reef");
    expect(readReefView(storage, null)).toBe("reef");
    writeReefView(null, "proj-a", "board");
    writeReefView(storage, null, "board");
    expect(storage.data.size).toBe(0);
  });

  it("browserReefViewStorage returns null when the page has no localStorage (node)", () => {
    expect(browserReefViewStorage()).toBeNull();
  });
});

describe("ReefViewStore", () => {
  it("starts on Reef with no project", () => {
    const store = new ReefViewStore(memoryStorage());
    expect(store.getView()).toBe("reef");
    expect(store.getProjectId()).toBeNull();
  });

  it("select changes the view, remembers it for the current project, and notifies once", () => {
    const storage = memoryStorage();
    const store = new ReefViewStore(storage);
    store.setProject("proj-a");
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.select("swarm");
    expect(store.getView()).toBe("swarm");
    expect(storage.data.get(reefViewStorageKey("proj-a"))).toBe("swarm");
    expect(calls).toBe(1);
  });

  it("selecting the view already shown changes nothing and does not notify", () => {
    const storage = memoryStorage();
    const store = new ReefViewStore(storage);
    store.setProject("proj-a");
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.select("reef");
    expect(calls).toBe(0);
    expect(storage.data.size).toBe(0);
  });

  it("setProject loads the view stored for that project", () => {
    const storage = memoryStorage({ [reefViewStorageKey("proj-b")]: "office" });
    const store = new ReefViewStore(storage);
    store.setProject("proj-a");
    store.select("board");
    store.setProject("proj-b");
    expect(store.getView()).toBe("office");
    store.setProject("proj-a");
    expect(store.getView()).toBe("board");
  });

  it("switching projects while open does not carry the view across", () => {
    const store = new ReefViewStore(memoryStorage());
    store.setProject("proj-a");
    store.select("swarm");
    store.setProject("proj-b");
    expect(store.getView()).toBe("reef");
  });

  it("setProject with the same project does not notify", () => {
    const store = new ReefViewStore(memoryStorage());
    store.setProject("proj-a");
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.setProject("proj-a");
    expect(calls).toBe(0);
  });

  it("an unsubscribed listener is not called again", () => {
    const store = new ReefViewStore(memoryStorage());
    store.setProject("proj-a");
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    store.select("office");
    off();
    store.select("board");
    expect(calls).toBe(1);
  });

  it("works without storage: the choice holds in memory for the session", () => {
    const store = new ReefViewStore(null);
    store.setProject("proj-a");
    store.select("board");
    expect(store.getView()).toBe("board");
    store.setProject("proj-b");
    store.setProject("proj-a");
    expect(store.getView()).toBe("reef");
  });
});
