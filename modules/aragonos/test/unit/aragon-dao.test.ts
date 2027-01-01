import { describe, it } from "bun:test";
import {
  AddressSet,
  address,
  BindingsManager,
  BindingsSpace,
} from "@evmcrispr/sdk";
import type { CompletionContext } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import { getAddress, keccak256, toHex, zeroAddress } from "viem";
import { types } from "../../src/argTypes";
import {
  cloneDao,
  countApps,
  type DaoContext,
  getKernel,
  getPermission,
  getPermissionManager,
  getPermissions,
  hasPermission,
  hasPermissionManager,
  resolveApp,
} from "../../src/dao";
import type { App, PermissionMap, Role } from "../../src/types";
import { buildAppPermissions } from "../../src/utils/apps";
import {
  getCachedDAO,
  setCachedDAO,
  setCompletionDAO,
} from "../../src/utils/completion";

function createMockApp(
  name: string,
  address: string,
  permissions: PermissionMap = new Map(),
): App {
  return {
    name,
    address: address as `0x${string}`,
    codeAddress: `0x${"cc".repeat(20)}` as `0x${string}`,
    contentUri: "",
    abi: [],
    permissions,
    registryName: "aragonpm.eth",
  };
}

function createMockDAO(): {
  dao: DaoContext;
  kernelAddr: string;
  agentAddr: string;
  agent2Addr: string;
  vaultAddr: string;
  roleHash: string;
  grantee: `0x${string}`;
  manager: `0x${string}`;
} {
  const kernelAddr = "0x1111111111111111111111111111111111111111";
  const agentAddr = "0x2222222222222222222222222222222222222222";
  const agent2Addr = "0x6666666666666666666666666666666666666666";
  const vaultAddr = "0x3333333333333333333333333333333333333333";
  const roleHash = keccak256(toHex("TRANSFER_ROLE"));
  const grantee = "0x4444444444444444444444444444444444444444" as `0x${string}`;
  const manager = "0x5555555555555555555555555555555555555555" as `0x${string}`;

  const agentPermissions: PermissionMap = new Map([
    [
      roleHash,
      {
        manager,
        grantees: new AddressSet([grantee]),
      } as Role,
    ],
  ]);

  const kernel = createMockApp("kernel", kernelAddr);
  const agent = createMockApp("agent", agentAddr, agentPermissions);
  const agent2 = createMockApp("agent", agent2Addr);
  const vault = createMockApp("vault", vaultAddr);

  return {
    dao: {
      apps: [kernel, agent, agent2, vault],
      name: "test-dao",
    },
    kernelAddr,
    agentAddr,
    agent2Addr,
    vaultAddr,
    roleHash,
    grantee,
    manager,
  };
}

describe("AragonOS > DAO helpers", () => {
  describe("basic properties", () => {
    it("should return the kernel app", () => {
      const { dao, kernelAddr } = createMockDAO();
      expect(getKernel(dao).name).to.equal("kernel");
      expect(getKernel(dao).address).to.equal(kernelAddr);
    });

    it("should return the name", () => {
      const { dao } = createMockDAO();
      expect(dao.name).to.equal("test-dao");
    });

    it("should expose the apps list", () => {
      const { dao } = createMockDAO();
      expect(dao.apps).to.have.lengthOf(4);
    });
  });

  describe("resolveApp()", () => {
    it("should resolve by name", () => {
      const { dao, agentAddr } = createMockDAO();
      const app = resolveApp(dao, "agent");
      expect(app).to.not.be.undefined;
      expect(app!.address).to.equal(agentAddr);
    });

    it("should resolve a later instance by index", () => {
      const { dao, agent2Addr } = createMockDAO();
      const app = resolveApp(dao, "agent", 1);
      expect(app).to.not.be.undefined;
      expect(app!.address).to.equal(agent2Addr);
    });

    it("should resolve by address", () => {
      const { dao, agentAddr } = createMockDAO();
      const app = resolveApp(dao, agentAddr);
      expect(app).to.not.be.undefined;
      expect(app!.name).to.equal("agent");
    });

    it("should return undefined for out-of-range indexes", () => {
      const { dao } = createMockDAO();
      expect(resolveApp(dao, "agent", 2)).to.be.undefined;
    });

    it("should return undefined for unknown names", () => {
      const { dao } = createMockDAO();
      expect(resolveApp(dao, "nonexistent")).to.be.undefined;
    });

    it("should return undefined for unknown addresses", () => {
      const { dao } = createMockDAO();
      expect(resolveApp(dao, "0x9999999999999999999999999999999999999999")).to
        .be.undefined;
    });
  });

  describe("countApps()", () => {
    it("should count instances sharing a name", () => {
      const { dao } = createMockDAO();
      expect(countApps(dao, "agent")).to.equal(2);
      expect(countApps(dao, "vault")).to.equal(1);
      expect(countApps(dao, "nonexistent")).to.equal(0);
    });
  });

  describe("permissions", () => {
    it("getPermission() should return the role for an app", () => {
      const { dao, roleHash } = createMockDAO();
      const role = getPermission(dao, "agent", "TRANSFER_ROLE");
      expect(role).to.not.be.undefined;
      expect(role).to.equal(getPermission(dao, "agent", roleHash));
    });

    it("getPermission() should return undefined for non-existent role", () => {
      const { dao } = createMockDAO();
      expect(getPermission(dao, "agent", "NON_EXISTENT")).to.be.undefined;
    });

    it("getPermission() should return undefined for non-existent app", () => {
      const { dao } = createMockDAO();
      expect(getPermission(dao, "nonexistent", "TRANSFER_ROLE")).to.be
        .undefined;
    });

    it("hasPermission() should return true when grantee has the role", () => {
      const { dao, grantee } = createMockDAO();
      expect(hasPermission(dao, grantee, "agent", "TRANSFER_ROLE")).to.be.true;
    });

    it("hasPermission() should return false for unknown grantees", () => {
      const { dao } = createMockDAO();
      const unknown =
        "0x9999999999999999999999999999999999999999" as `0x${string}`;
      expect(hasPermission(dao, unknown, "agent", "TRANSFER_ROLE")).to.be.false;
    });

    it("hasPermissionManager() should return true when manager exists", () => {
      const { dao } = createMockDAO();
      expect(hasPermissionManager(dao, "agent", "TRANSFER_ROLE")).to.be.true;
    });

    it("hasPermissionManager() should return false for non-existent role", () => {
      const { dao } = createMockDAO();
      expect(hasPermissionManager(dao, "agent", "UNKNOWN_ROLE")).to.be.false;
    });

    it("getPermissionManager() should return the manager address", () => {
      const { dao, manager } = createMockDAO();
      expect(getPermissionManager(dao, "agent", "TRANSFER_ROLE")).to.equal(
        manager,
      );
    });

    it("getPermissionManager() should return undefined for non-existent role", () => {
      const { dao } = createMockDAO();
      expect(getPermissionManager(dao, "agent", "UNKNOWN_ROLE")).to.be
        .undefined;
    });

    it("getPermissions() should list permissions with display-ready identifiers", () => {
      const { dao } = createMockDAO();
      const perms = getPermissions(dao);
      expect(perms).to.have.lengthOf(4);
      expect(perms.map(([name]) => name)).to.eql([
        "kernel",
        "agent",
        "agent 1",
        "vault",
      ]);
      const agentPerms = perms.find(([name]) => name === "agent");
      expect(agentPerms![1].size).to.equal(1);
    });
  });

  describe("clone()", () => {
    it("should return a new DAO context", () => {
      const { dao } = createMockDAO();
      const cloned = cloneDao(dao);
      expect(cloned).to.not.equal(dao);
      expect(cloned.name).to.equal(dao.name);
    });

    it("should have independent app lists", () => {
      const { dao } = createMockDAO();
      const cloned = cloneDao(dao);
      expect(cloned.apps).to.not.equal(dao.apps);
      expect(cloned.apps).to.have.lengthOf(dao.apps.length);
    });
  });
});

describe("Aragon permissions and completion state", () => {
  it("keeps case-insensitive grantee membership through a cache copy", () => {
    const { dao } = createMockDAO();
    const account = getAddress("0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef");
    const role = getPermission(dao, "agent", "TRANSFER_ROLE")!;
    role.grantees.add(account);
    const copy = cloneDao(dao);
    expect(hasPermission(copy, account, "agent", "TRANSFER_ROLE")).to.equal(
      true,
    );
    getPermission(copy, "agent", "TRANSFER_ROLE")!.grantees.delete(account);
    expect(hasPermission(dao, account, "agent", "TRANSFER_ROLE")).to.equal(
      true,
    );
  });

  it("matches an explicit role hash regardless of case, including on imported roles", () => {
    const { dao, roleHash, manager } = createMockDAO();
    const upper = `0x${roleHash.slice(2).toUpperCase()}`;
    expect(getPermission(dao, "agent", upper)).to.equal(
      getPermission(dao, "agent", roleHash),
    );
    const permissions = buildAppPermissions(
      [],
      [{ roleHash: upper, manager, grantees: [] }],
    );
    expect(permissions.get(roleHash)?.manager).to.equal(manager);
  });

  it("a zero manager is not a permission manager", () => {
    const { dao, roleHash } = createMockDAO();
    getPermission(dao, "agent", roleHash)!.manager = zeroAddress;
    expect(hasPermissionManager(dao, "agent", roleHash)).to.equal(false);
    expect(getPermissionManager(dao, "agent", roleHash)).to.equal(undefined);
  });

  it("keeps each chain's DAO separate for the same name", () => {
    const cache = new BindingsManager();
    const { dao } = createMockDAO();
    setCachedDAO(cache, "example", dao, 1);
    expect(getCachedDAO(cache, "example", 1)).to.equal(dao);
    expect(getCachedDAO(cache, "example", 100)).to.equal(undefined);
  });

  it("uses the configured Aragon resolver during completion", async () => {
    const bindings = new BindingsManager();
    const custom = "0x1234567890123456789012345678901234567890";
    bindings.setBinding(
      "$aragonos:ensResolver",
      address(custom),
      BindingsSpace.USER,
    );
    const calls: string[] = [];
    const ctx = {
      chainId: 1,
      bindings,
      cache: new BindingsManager(),
      client: {
        getChainId: async () => 1,
        readContract: async (request: { address: string }) => {
          calls.push(request.address);
          return zeroAddress;
        },
      },
    } as unknown as CompletionContext;
    await types.dao.resolve!("example", ctx);
    expect(calls).to.deep.equal([custom]);
  });

  it("offers a usable address expression for each installed instance", async () => {
    const bindings = new BindingsManager();
    const { dao } = createMockDAO();
    setCompletionDAO(bindings, dao);
    const items = await types.app.completions!({
      bindings,
    } as CompletionContext);
    expect(
      items
        ?.filter((item) => item.label.startsWith("agent"))
        .map((item) => item.insertText),
    ).to.deep.equal(["@aragonos:app(agent)", "@aragonos:app(agent 1)"]);
  });
});
