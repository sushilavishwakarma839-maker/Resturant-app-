import { KeyRound, Loader2, Plus, Shield, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';
import { formatDateTime } from '../../lib/exporters';
import type { Permission, RestaurantMember, Role } from '../../types/saas';
import { ConfirmDialog, ModalShell, PasswordInput } from '../ui/DialogShell';

interface StaffRbacManagerProps {
  restaurantSlug: string;
  onNotify: (msg: string) => void;
}

export function StaffRbacManager({ restaurantSlug, onNotify }: StaffRbacManagerProps) {
  const [staff, setStaff] = useState<RestaurantMember[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [loading, setLoading] = useState(true);

  const [staffModal, setStaffModal] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState('');
  const [creatingStaff, setCreatingStaff] = useState(false);

  const [roleModal, setRoleModal] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRolePerms, setNewRolePerms] = useState<string[]>(['menu.view', 'orders.view']);
  const [creatingRole, setCreatingRole] = useState(false);

  const [resetModal, setResetModal] = useState<RestaurantMember | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resettingPassword, setResettingPassword] = useState(false);

  const [confirmDeactivate, setConfirmDeactivate] = useState<RestaurantMember | null>(null);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [busyPermKey, setBusyPermKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await apiFetch<{
        staff: RestaurantMember[];
        roles: Role[];
        permissions: Permission[];
      }>('/api/tenant/staff');
      setStaff(res.staff);
      setRoles(res.roles);
      setPermissions(res.permissions);
      setRoleId((prev) => prev || res.roles[0]?.id || '');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load staff and roles.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateStaff = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingStaff(true);
    try {
      await apiFetch('/api/tenant/staff', {
        method: 'POST',
        body: { fullName: fullName.trim(), email: email.trim(), mobile: mobile.trim(), username: username.trim(), password, roleId },
      });
      setStaffModal(false);
      setFullName('');
      setEmail('');
      setMobile('');
      setUsername('');
      setPassword('');
      onNotify('Staff account created. They can sign in immediately scoped to this restaurant.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to create staff account.');
    } finally {
      setCreatingStaff(false);
    }
  };

  const executeToggleStaff = async (member: RestaurantMember) => {
    setBusyMemberId(member.id);
    try {
      await apiFetch(`/api/tenant/staff/${member.id}`, {
        method: 'PATCH',
        body: { isActive: !member.isActive },
      });
      onNotify(`${member.fullName} is now ${!member.isActive ? 'active' : 'deactivated'}.`);
      setConfirmDeactivate(null);
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleRoleChange = async (memberId: string, nextRoleId: string) => {
    setBusyMemberId(memberId);
    try {
      await apiFetch(`/api/tenant/staff/${memberId}`, {
        method: 'PATCH',
        body: { roleId: nextRoleId },
      });
      onNotify('Staff role updated.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Role update failed.');
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetModal) return;
    setResettingPassword(true);
    try {
      await apiFetch(`/api/tenant/staff/${resetModal.id}`, {
        method: 'PATCH',
        body: { newPassword: resetPasswordVal },
      });
      setResetModal(null);
      setResetPasswordVal('');
      onNotify('Staff password reset securely.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setResettingPassword(false);
    }
  };

  const handleCreateRole = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingRole(true);
    try {
      await apiFetch('/api/tenant/roles', {
        method: 'POST',
        body: { name: newRoleName.trim(), permissionKeys: newRolePerms },
      });
      setRoleModal(false);
      setNewRoleName('');
      onNotify('Custom role created.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create role.');
    } finally {
      setCreatingRole(false);
    }
  };

  const handleToggleRolePerm = async (role: Role, permKey: string) => {
    const cellKey = `${role.id}:${permKey}`;
    setBusyPermKey(cellKey);
    const exists = role.permissionKeys.includes(permKey);
    const next = exists
      ? role.permissionKeys.filter((k) => k !== permKey)
      : [...role.permissionKeys, permKey];
    try {
      await apiFetch(`/api/tenant/roles/${role.id}`, {
        method: 'PATCH',
        body: { permissionKeys: next },
      });
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update permission.');
    } finally {
      setBusyPermKey(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-44 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
        <div className="h-56 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Staff Accounts */}
      <div className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden">
        <div className="p-5 border-b border-[#E5E2DC] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-display font-bold text-stone-900">
              Restaurant Staff Accounts ({staff.length})
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Staff sign in with their username or email under restaurant slug{' '}
              <span className="font-mono text-stone-700">{restaurantSlug}</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setStaffModal(true)}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" strokeWidth={1.75} /> Add Staff Member
          </button>
        </div>

        {staff.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-stone-700">No staff accounts yet</p>
            <p className="text-xs text-stone-500">
              Add accounts for Managers, Cashiers, Waiters, or Kitchen staff to delegate daily operations.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EC] border-b border-[#E5E2DC] text-stone-600">
                <tr>
                  <th className="py-3 px-4 font-medium">Staff Member</th>
                  <th className="py-3 px-4 font-medium">Username</th>
                  <th className="py-3 px-4 font-medium">Role</th>
                  <th className="py-3 px-4 font-medium">Last Active</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E2DC]/70">
                {staff.map((m) => {
                  const busy = busyMemberId === m.id;
                  return (
                    <tr key={m.id} className="hover:bg-[#F8F7F5]/70">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-stone-900">{m.fullName}</p>
                        <p className="text-[11px] text-stone-500">
                          {m.email} · {m.mobile}
                        </p>
                      </td>
                      <td className="py-3 px-4 font-mono text-stone-800">{m.username}</td>
                      <td className="py-3 px-4">
                        <select
                          aria-label={`Assign role for ${m.fullName}`}
                          disabled={busy}
                          value={m.roleId}
                          onChange={(e) => void handleRoleChange(m.id, e.target.value)}
                          className="h-8 text-xs border border-stone-300 rounded-lg px-2 bg-white text-stone-900 disabled:opacity-50"
                        >
                          {roles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-4 text-stone-500 whitespace-nowrap">
                        {m.lastActiveAt ? formatDateTime(m.lastActiveAt) : 'Never signed in'}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            m.isActive ? 'text-[#15803D]' : 'text-red-700'
                          }`}
                        >
                          {m.isActive ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setResetPasswordVal('');
                              setResetModal(m);
                            }}
                            className="h-8 px-2.5 border border-stone-300 rounded-lg text-stone-700 hover:bg-stone-50 inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" strokeWidth={1.75} /> Reset PW
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              m.isActive ? setConfirmDeactivate(m) : void executeToggleStaff(m)
                            }
                            className={`h-8 px-2.5 rounded-lg font-medium disabled:opacity-50 cursor-pointer ${
                              m.isActive
                                ? 'border border-stone-300 text-stone-700 hover:bg-stone-50'
                                : 'bg-[#15803D] text-white hover:bg-[#166534]'
                            }`}
                          >
                            {busy ? 'Saving...' : m.isActive ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Role-Based Permission Matrix */}
      <div className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden">
        <div className="p-5 border-b border-[#E5E2DC] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-display font-bold text-stone-900 inline-flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#15803D]" strokeWidth={1.75} />
              Role-Based Access Control (RBAC) Matrix
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Permissions are enforced on server API routes for every staff role.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setRoleModal(true)}
            className="h-9 px-3 text-xs font-medium border border-stone-300 text-stone-800 hover:bg-stone-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.75} /> New Custom Role
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F2F0EC] border-b border-[#E5E2DC] text-stone-600">
              <tr>
                <th className="py-3 px-4 font-medium">Permission</th>
                {roles.map((r) => (
                  <th key={r.id} className="py-3 px-3 text-center font-semibold text-stone-900 whitespace-nowrap">
                    {r.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E2DC]/70">
              {permissions.map((perm) => (
                <tr key={perm.key} className="hover:bg-[#F8F7F5]/60">
                  <td className="py-2.5 px-4">
                    <span className="font-medium text-stone-900">{perm.label}</span>
                    <span className="ml-2 font-mono text-[10px] text-stone-400">{perm.key}</span>
                  </td>
                  {roles.map((role) => {
                    const cellKey = `${role.id}:${perm.key}`;
                    return (
                      <td key={role.id} className="py-2.5 px-3 text-center">
                        <input
                          type="checkbox"
                          disabled={busyPermKey === cellKey}
                          checked={role.permissionKeys.includes(perm.key)}
                          onChange={() => void handleToggleRolePerm(role, perm.key)}
                          className="w-4 h-4 rounded border-stone-300 accent-[#15803D] cursor-pointer disabled:opacity-50"
                          aria-label={`${role.name} - ${perm.label}`}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Staff Modal */}
      <ModalShell
        open={staffModal}
        onClose={() => !creatingStaff && setStaffModal(false)}
        title="Create Staff Account"
        subtitle={`Scoped to ${restaurantSlug}`}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleCreateStaff} className="p-5 space-y-3.5">
          <div>
            <label htmlFor="staff-full-name" className="block text-xs font-medium text-stone-700 mb-1">
              Full Name
            </label>
            <input
              id="staff-full-name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="staff-email" className="block text-xs font-medium text-stone-700 mb-1">
                Email
              </label>
              <input
                id="staff-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="staff-mobile" className="block text-xs font-medium text-stone-700 mb-1">
                Mobile
              </label>
              <input
                id="staff-mobile"
                required
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="staff-username" className="block text-xs font-medium text-stone-700 mb-1">
                Login Username
              </label>
              <input
                id="staff-username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="staff-password" className="block text-xs font-medium text-stone-700 mb-1">
                Password (min 6 chars)
              </label>
              <PasswordInput
                id="staff-password"
                minLength={6}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label htmlFor="staff-role" className="block text-xs font-medium text-stone-700 mb-1">
              Assign Role
            </label>
            <select
              id="staff-role"
              value={roleId}
              onChange={(e) => setRoleId(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E2DC]">
            <button
              type="button"
              disabled={creatingStaff}
              onClick={() => setStaffModal(false)}
              className="h-9 px-3.5 text-xs font-medium text-stone-700 border border-stone-300 hover:bg-stone-50 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingStaff}
              className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {creatingStaff && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Create Account
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Create Custom Role Modal */}
      <ModalShell
        open={roleModal}
        onClose={() => !creatingRole && setRoleModal(false)}
        title="Create Custom Role"
        subtitle="Select the server-enforced permissions for this role"
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleCreateRole} className="p-5 space-y-4">
          <div>
            <label htmlFor="role-name" className="block text-xs font-medium text-stone-700 mb-1">
              Role Name
            </label>
            <input
              id="role-name"
              required
              value={newRoleName}
              onChange={(e) => setNewRoleName(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div>
            <p className="text-xs font-medium text-stone-700 mb-2">Permissions</p>
            <div className="space-y-2 max-h-52 overflow-y-auto p-3 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC]">
              {permissions.map((p) => (
                <label key={p.key} className="flex items-center gap-2.5 text-xs text-stone-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newRolePerms.includes(p.key)}
                    onChange={(e) =>
                      setNewRolePerms(
                        e.target.checked
                          ? [...newRolePerms, p.key]
                          : newRolePerms.filter((k) => k !== p.key),
                      )
                    }
                    className="w-4 h-4 rounded border-stone-300 accent-[#15803D]"
                  />
                  <span>{p.label}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E2DC]">
            <button
              type="button"
              disabled={creatingRole}
              onClick={() => setRoleModal(false)}
              className="h-9 px-3.5 text-xs font-medium text-stone-700 border border-stone-300 hover:bg-stone-50 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingRole}
              className="h-9 px-4 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {creatingRole && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Role
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Reset Staff Password Modal */}
      <ModalShell
        open={Boolean(resetModal)}
        onClose={() => !resettingPassword && setResetModal(null)}
        title="Reset Staff Password"
        subtitle={resetModal ? resetModal.fullName : undefined}
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleResetPassword} className="p-5 space-y-4">
          <div>
            <label htmlFor="reset-staff-pw" className="block text-xs font-medium text-stone-700 mb-1">
              New Password (min 6 characters)
            </label>
            <PasswordInput
              id="reset-staff-pw"
              minLength={6}
              required
              value={resetPasswordVal}
              onChange={(e) => setResetPasswordVal(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E2DC]">
            <button
              type="button"
              disabled={resettingPassword}
              onClick={() => setResetModal(null)}
              className="h-9 px-3.5 text-xs font-medium text-stone-700 border border-stone-300 hover:bg-stone-50 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={resettingPassword}
              className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {resettingPassword && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Update Password
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Confirm Deactivate Staff */}
      <ConfirmDialog
        open={Boolean(confirmDeactivate)}
        title="Deactivate Staff Account?"
        description={
          confirmDeactivate
            ? `${confirmDeactivate.fullName} (${confirmDeactivate.username}) will be signed out and unable to access this restaurant until reactivated.`
            : ''
        }
        confirmLabel="Deactivate"
        loading={Boolean(confirmDeactivate && busyMemberId === confirmDeactivate.id)}
        onConfirm={() => {
          if (confirmDeactivate) return executeToggleStaff(confirmDeactivate);
        }}
        onCancel={() => setConfirmDeactivate(null)}
      />
    </div>
  );
}
