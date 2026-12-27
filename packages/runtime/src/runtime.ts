import {
  CapsulesStore,
  ContextObjectsStore,
  EventsStore,
  LeasesStore,
  LocalDb,
  PluginUsesStore,
  RelationsStore,
  RepositoriesStore,
  SessionsStore,
} from '@context-workspace/database';
import { EventLoop } from './event-loop.js';
import { RuntimeContextAssembler } from './runtime-context.js';
import { hasEnded } from './server-process.js';
import { SessionManager } from './session-manager.js';

/** One open store with everything that reads and writes it. Whoever opens it closes it. */
export class ContextRuntime {
  readonly db: LocalDb;

  readonly repositories: RepositoriesStore;
  readonly capsules: CapsulesStore;
  readonly rawSessions: SessionsStore;
  readonly events: EventsStore;
  readonly objects: ContextObjectsStore;
  readonly relations: RelationsStore;
  readonly leases: LeasesStore;
  readonly pluginUses: PluginUsesStore;

  readonly sessions: SessionManager;
  readonly eventLoop: EventLoop;
  readonly context: RuntimeContextAssembler;

  constructor({ dbPath }: { dbPath: string }) {
    this.db = new LocalDb({ dbPath });
    const { db } = this.db;
    this.repositories = new RepositoriesStore(db);
    this.capsules = new CapsulesStore(db);
    this.rawSessions = new SessionsStore(db, hasEnded);
    this.events = new EventsStore(db);
    this.objects = new ContextObjectsStore(db);
    this.relations = new RelationsStore(db);
    this.leases = new LeasesStore(db, hasEnded);
    this.pluginUses = new PluginUsesStore(db);

    this.sessions = new SessionManager(this.rawSessions, this.capsules);
    this.eventLoop = new EventLoop(this.events);
    this.context = new RuntimeContextAssembler(this.objects, this.relations);
  }

  close(): void {
    this.db.close();
  }
}
