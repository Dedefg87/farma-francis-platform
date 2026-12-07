import { beforeEach, describe, expect, it, vi } from "vitest";
import { conversations, surveyResponses, users } from "../drizzle/schema";

const dbMock = vi.hoisted(() => ({ getDb: vi.fn() }));

vi.mock("./db", () => ({ getDb: dbMock.getDb }));

import { agentsRouter } from "./routers-agents";

function at(minutes: number): Date {
  return new Date(Date.UTC(2026, 0, 1, 10, minutes, 0));
}

function makeDb(
  messages: unknown[],
  conversationOverrides: Record<string, unknown> = {},
  surveys: unknown[] = []
) {
  return {
    select() {
      return {
        from(table: unknown) {
          if (table === users) {
            return {
              orderBy: async () => [
                { id: 7, name: "Ana", email: "ana@example.com" },
              ],
            };
          }
          if (table === conversations) {
            return {
              where: async () => [
                {
                  id: 1,
                  assignedTo: 7,
                  status: "closed",
                  openedAt: at(0),
                  closedAt: at(30),
                  lastMessageAt: at(30),
                  ...conversationOverrides,
                },
              ],
            };
          }
          if (table === surveyResponses) {
            return Object.assign(Promise.resolve(surveys), {
              where: async () => surveys,
            });
          }
          return Promise.resolve([]);
        },
      };
    },
    async execute() {
      // MySQL2/Drizzle raw queries return `[rows, fields]`.
      return [messages, []];
    },
  };
}

describe("agent response time", () => {
  beforeEach(() => vi.clearAllMocks());

  it("averages every customer→agent response and ignores consecutive agent messages", async () => {
    const messages = [
      {
        id: 1,
        conversationId: 1,
        senderId: null,
        senderType: "customer",
        createdAt: at(0),
      },
      {
        id: 2,
        conversationId: 1,
        senderId: 7,
        senderType: "agent",
        createdAt: at(4),
      },
      {
        id: 3,
        conversationId: 1,
        senderId: 7,
        senderType: "agent",
        createdAt: at(5),
      },
      {
        id: 4,
        conversationId: 1,
        senderId: null,
        senderType: "customer",
        createdAt: at(10),
      },
      {
        id: 5,
        conversationId: 1,
        senderId: null,
        senderType: "customer",
        createdAt: at(11),
      },
      {
        id: 6,
        conversationId: 1,
        senderId: 7,
        senderType: "agent",
        createdAt: at(15),
      },
      {
        id: 7,
        conversationId: 1,
        senderId: null,
        senderType: "customer",
        createdAt: at(20),
      },
      {
        id: 8,
        conversationId: 1,
        senderId: 7,
        senderType: "agent",
        createdAt: at(23),
      },
    ];
    dbMock.getDb.mockResolvedValue(makeDb(messages));

    const caller = agentsRouter.createCaller({
      user: { id: 7, role: "admin", name: "Ana" },
    } as any);
    const result = await caller.list({
      page: 1,
      pageSize: 10,
      timeRange: "all",
      sortBy: "response_time",
    });

    expect(result).toHaveLength(1);
    expect(result[0].avgResponseTime).toBe(4); // (4 + 5 + 3) / 3
    expect(result[0].responseCount).toBe(3);
  });

  it("returns no response time when no customer→agent response exists", async () => {
    dbMock.getDb.mockResolvedValue(
      makeDb([
        {
          id: 1,
          conversationId: 1,
          senderId: 7,
          senderType: "agent",
          createdAt: at(0),
        },
        {
          id: 2,
          conversationId: 1,
          senderId: null,
          senderType: "customer",
          createdAt: at(1),
        },
      ])
    );

    const caller = agentsRouter.createCaller({ user: { id: 7 } } as any);
    const result = await caller.list({ timeRange: "all" });
    expect(result[0].avgResponseTime).toBe(0);
    expect(result[0].responseCount).toBe(0);
  });
});

describe("agent ticket outcomes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps total tickets separate and resolves only conversations closed as venda", async () => {
    const caller = agentsRouter.createCaller({ user: { id: 7 } } as any);

    dbMock.getDb.mockResolvedValue(
      makeDb([], { status: "closed", closeReason: "orcamento" })
    );
    const orcamentoResult = await caller.list({ timeRange: "7d" });
    expect(orcamentoResult[0].totalTickets).toBe(1);
    expect(orcamentoResult[0].resolvedTickets).toBe(0);

    dbMock.getDb.mockResolvedValue(
      makeDb([], { status: "closed", closeReason: "venda" })
    );
    const vendaResult = await caller.list({ timeRange: "7d" });
    expect(vendaResult[0].totalTickets).toBe(1);
    expect(vendaResult[0].resolvedTickets).toBe(1);
  });
});

describe("agent satisfaction", () => {
  beforeEach(() => vi.clearAllMocks());

  it("calculates the mean of valid customer ratings for the selected period", async () => {
    dbMock.getDb.mockResolvedValue(
      makeDb([], {}, [
        { agentId: 7, rating: 4 },
        { agentId: 7, rating: 5 },
        { agentId: 7, rating: 0 },
        { agentId: null, rating: 1 },
      ])
    );

    const caller = agentsRouter.createCaller({ user: { id: 7 } } as any);
    const result = await caller.list({ timeRange: "7d" });
    expect(result[0].satisfactionRate).toBe(90); // (4 + 5) / 2 / 5
    expect(result[0].satisfactionResponseCount).toBe(2);
  });
});
