param(
  [string]$RequestPath = "",
  [string]$ResultPath = "",
  [switch]$Serve
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Write-Result([string]$Json) {
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($ResultPath, $Json, $utf8)
}

try {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

public static class TierCBroker {
  const uint WRITE_RESTRICTED = 0x8;
  const uint DISABLE_MAX_PRIVILEGE = 0x1;
  const uint LUA_TOKEN = 0x4;
  const uint TOKEN_ALL = 0xF01FF;
  const uint CREATE_NO_WINDOW = 0x08000000;
  const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
  const uint CREATE_SUSPENDED = 0x00000004;
  const uint SE_GROUP_LOGON_ID = 0xC0000000;
  const uint GENERIC_ALL = 0x10000000;
  const uint WAIT_TIMEOUT = 258;
  const int TokenGroups = 2;
  const int TokenDefaultDacl = 6;
  const int WinWorldSid = 1;
  const int SECURITY_MAX_SID_SIZE = 68;
  // Mandatory Integrity Control. The sandboxed token runs at Low; the worktree and temp are labelled Low so the
  // sandbox can write them; .git and node_modules are labelled Medium so NO_WRITE_UP blocks write AND delete.
  const int TokenIntegrityLevel = 25;
  const uint SE_GROUP_INTEGRITY = 0x20;
  const uint LABEL_SECURITY_INFORMATION = 0x10;
  const uint DACL_SECURITY_INFORMATION = 0x4;
  const int SE_FILE_OBJECT = 1;
  const uint SDDL_REVISION_1 = 1;
  const string LOW_INTEGRITY_SID = "S-1-16-4096";
  // Carried only by programs in the low guard. No account has it. Attempt roots refuse it, see MarkRoot.
  const string GUARD_SID = "S-1-5-21-1163283265-1381126227-1397051205-1977";
  const int TokenUserClass = 1;
  const uint SE_GROUP_USE_FOR_DENY_ONLY = 0x10;
  const uint WRITE_OWNER = 0x80000;
  const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

  [StructLayout(LayoutKind.Sequential)]
  public struct SID_AND_ATTRIBUTES {
    public IntPtr Sid;
    public uint Attributes;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct TOKEN_DEFAULT_DACL {
    public IntPtr DefaultDacl;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public int dwX;
    public int dwY;
    public int dwXSize;
    public int dwYSize;
    public int dwXCountChars;
    public int dwYCountChars;
    public int dwFillAttribute;
    public int dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public int dwProcessId;
    public int dwThreadId;
  }

  [DllImport("kernel32.dll")]
  static extern IntPtr GetCurrentProcess();

  [DllImport("kernel32.dll")]
  static extern void Sleep(uint ms);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint ResumeThread(IntPtr hThread);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateProcess(IntPtr hProcess, uint exitCode);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr buf, int len, out int needed);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool SetTokenInformation(IntPtr token, int cls, ref TOKEN_DEFAULT_DACL info, int len);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool ConvertStringSidToSid(string text, out IntPtr sid);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool CreateWellKnownSid(int type, IntPtr domain, IntPtr sid, ref int size);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern int GetLengthSid(IntPtr sid);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool CopySid(int len, IntPtr dest, IntPtr src);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool CreateRestrictedToken(
    IntPtr existing,
    uint flags,
    uint disableCount,
    IntPtr disableList,
    uint deleteCount,
    IntPtr deleteList,
    uint restrictCount,
    SID_AND_ATTRIBUTES[] restrictList,
    out IntPtr restricted);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool InitializeAcl(IntPtr acl, int len, int revision);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool AddAccessAllowedAce(IntPtr acl, int revision, uint mask, IntPtr sid);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessAsUser(
    IntPtr token,
    string application,
    string commandLine,
    IntPtr processAttributes,
    IntPtr threadAttributes,
    bool inherit,
    uint flags,
    IntPtr env,
    string cwd,
    ref STARTUPINFO startup,
    out PROCESS_INFORMATION processInformation);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint ms);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr process, out uint code);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObject(IntPtr attributes, string name);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

  const int JobObjectExtendedLimitInformation = 9;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public IntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

  // The broker owns one kill-on-close job per launch. Closing it ends the wrapper and every descendant still in it.
  static IntPtr CreateKillOnCloseJob() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return IntPtr.Zero;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
    IntPtr mem = Marshal.AllocHGlobal(size);
    try {
      Marshal.StructureToPtr(info, mem, false);
      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, mem, (uint)size)) {
        CloseHandle(job);
        return IntPtr.Zero;
      }
    } finally {
      Marshal.FreeHGlobal(mem);
    }
    return job;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern uint GetDriveType(string root);

  [DllImport("advapi32.dll", SetLastError = true, EntryPoint = "SetTokenInformation")]
  static extern bool SetTokenInformationRaw(IntPtr token, int cls, IntPtr info, int len);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl, uint revision, out IntPtr descriptor, out uint size);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool GetSecurityDescriptorSacl(IntPtr descriptor, out bool present, out IntPtr sacl, out bool defaulted);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool GetSecurityDescriptorDacl(IntPtr descriptor, out bool present, out IntPtr dacl, out bool defaulted);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern uint SetNamedSecurityInfoW(string name, int objectType, uint info, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern uint GetNamedSecurityInfoW(string name, int objectType, uint info, out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr descriptor, uint revision, uint info, out IntPtr text, out uint length);

  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr memory);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool SetFileSecurityW(string path, uint section, byte[] descriptor);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool SetKernelObjectSecurity(IntPtr handle, uint section, IntPtr descriptor);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationProcess(IntPtr process, int what, [Out] IntPtr[] data, int size, out int got);

  static string Esc(string value) {
    if (value == null) return "";
    return value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n");
  }

  static string Error(string message) {
    return "{\"ok\":false,\"error\":\"" + Esc(message) + "\"}";
  }

  static IntPtr CopyOf(IntPtr sid) {
    int len = GetLengthSid(sid);
    IntPtr dest = Marshal.AllocHGlobal(len);
    if (!CopySid(len, dest, sid)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    return dest;
  }

  static IntPtr LogonSid(IntPtr token) {
    int needed;
    GetTokenInformation(token, TokenGroups, IntPtr.Zero, 0, out needed);
    IntPtr buf = Marshal.AllocHGlobal(needed);
    if (!GetTokenInformation(token, TokenGroups, buf, needed, out needed)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
    int count = Marshal.ReadInt32(buf);
    int size = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
    int start = (4 + (IntPtr.Size - 1)) & ~(IntPtr.Size - 1);
    for (int i = 0; i < count; i++) {
      IntPtr entry = new IntPtr(buf.ToInt64() + start + (i * size));
      SID_AND_ATTRIBUTES group = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(entry, typeof(SID_AND_ATTRIBUTES));
      if ((group.Attributes & SE_GROUP_LOGON_ID) == SE_GROUP_LOGON_ID) {
        IntPtr copy = CopyOf(group.Sid);
        Marshal.FreeHGlobal(buf);
        return copy;
      }
    }
    Marshal.FreeHGlobal(buf);
    throw new Exception("The process token has no logon SID.");
  }

  // The SIDs of the low guard's second access check: all that the token has, the attempt's own SID and the guard's.
  // So the check refuses only what is denied to the guard by name, and pipes to child processes keep working.
  static SID_AND_ATTRIBUTES[] LowGuardSids(IntPtr token, IntPtr capability) {
    List<SID_AND_ATTRIBUTES> sids = new List<SID_AND_ATTRIBUTES>();
    IntPtr guard;
    if (!ConvertStringSidToSid(GUARD_SID, out guard)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    sids.Add(Plain(capability));
    sids.Add(Plain(guard));
    IntPtr user = TokenInformation(token, TokenUserClass);
    sids.Add(Plain(CopyOf(Marshal.ReadIntPtr(user))));
    Marshal.FreeHGlobal(user);
    IntPtr groups = TokenInformation(token, TokenGroups);
    int count = Marshal.ReadInt32(groups);
    int size = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
    for (int i = 0; i < count; i++) {
      IntPtr entry = new IntPtr(groups.ToInt64() + IntPtr.Size + (i * size));
      SID_AND_ATTRIBUTES group = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(entry, typeof(SID_AND_ATTRIBUTES));
      if ((group.Attributes & (SE_GROUP_USE_FOR_DENY_ONLY | SE_GROUP_INTEGRITY)) != 0) continue;
      sids.Add(Plain(CopyOf(group.Sid)));
    }
    Marshal.FreeHGlobal(groups);
    return sids.ToArray();
  }

  static SID_AND_ATTRIBUTES Plain(IntPtr sid) {
    SID_AND_ATTRIBUTES one = new SID_AND_ATTRIBUTES();
    one.Sid = sid;
    one.Attributes = 0;
    return one;
  }

  static IntPtr TokenInformation(IntPtr token, int what) {
    int needed;
    GetTokenInformation(token, what, IntPtr.Zero, 0, out needed);
    IntPtr buffer = Marshal.AllocHGlobal(needed);
    if (!GetTokenInformation(token, what, buffer, needed, out needed)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "GetTokenInformation " + what);
    }
    return buffer;
  }

  static IntPtr EveryoneSid() {
    int size = SECURITY_MAX_SID_SIZE;
    IntPtr sid = Marshal.AllocHGlobal(size);
    if (!CreateWellKnownSid(WinWorldSid, IntPtr.Zero, sid, ref size)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
    return sid;
  }

  static void SetDefaultDacl(IntPtr token, IntPtr logon, IntPtr capability) {
    int len = 256 + (2 * SECURITY_MAX_SID_SIZE);
    IntPtr acl = Marshal.AllocHGlobal(len);
    if (!InitializeAcl(acl, len, 2)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    if (!AddAccessAllowedAce(acl, 2, GENERIC_ALL, logon)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    if (!AddAccessAllowedAce(acl, 2, GENERIC_ALL, capability)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    TOKEN_DEFAULT_DACL dacl = new TOKEN_DEFAULT_DACL();
    dacl.DefaultDacl = acl;
    if (!SetTokenInformation(token, TokenDefaultDacl, ref dacl, Marshal.SizeOf(typeof(TOKEN_DEFAULT_DACL)))) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "SetTokenInformation TokenDefaultDacl");
    }
  }

  // Modify WITHOUT FILE_DELETE_CHILD. With delete-child on the Low worktree root, a Low process could delete the
  // Medium .git pointer through its parent (the child label is not consulted on that path). Files still delete
  // through their own DELETE right, which the Medium labels on .git and node_modules block under NO_WRITE_UP.
  static readonly FileSystemRights ALLOW_RIGHTS = FileSystemRights.Modify & ~FileSystemRights.DeleteSubdirectoriesAndFiles;

  static void Grant(string dir, SecurityIdentifier sid) {
    string target = LongPath(dir);
    Directory.CreateDirectory(target);
    DirectoryInfo info = new DirectoryInfo(target);
    DirectorySecurity security = info.GetAccessControl();
    if (!security.AreAccessRulesCanonical) throw new Exception("the rules of " + dir + " are out of order: " + ReadSecurityText(dir, DACL_SECURITY_INFORMATION));
    FileSystemAccessRule rule = new FileSystemAccessRule(
      sid,
      ALLOW_RIGHTS,
      InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
      PropagationFlags.None,
      AccessControlType.Allow);
    security.RemoveAccessRuleAll(rule);
    security.AddAccessRule(rule);
    info.SetAccessControl(security);
  }

  // No "Modify" here: it contains reading. In the low guard the second access check covers reading too, so a deny on it
  // would hide node_modules from every tool.
  const FileSystemRights DENY_WRITE_RIGHTS = FileSystemRights.Write
    | FileSystemRights.Delete
    | FileSystemRights.DeleteSubdirectoriesAndFiles
    | FileSystemRights.ChangePermissions
    | FileSystemRights.TakeOwnership;

  // Windows only honours long paths through the \\?\ prefix on .NET Framework; apply it past MAX_PATH.
  static string LongPath(string path) {
    if (path.Length < 240 || path.StartsWith("\\\\?\\")) return path;
    return "\\\\?\\" + path;
  }

  static bool IsReparsePoint(string path) {
    FileAttributes attributes = File.GetAttributes(LongPath(path));
    return (attributes & FileAttributes.ReparsePoint) == FileAttributes.ReparsePoint;
  }

  // Sets an explicit Allow Modify (grant) or Deny write (restrict) rule on one existing object.
  // Never creates the object: a missing path is an error, so a folder cannot be stamped by accident.
  static void SetRule(string path, SecurityIdentifier sid, bool isDirectory, bool deny) {
    string target = LongPath(path);
    FileSystemRights rights = deny ? DENY_WRITE_RIGHTS : ALLOW_RIGHTS;
    AccessControlType type = deny ? AccessControlType.Deny : AccessControlType.Allow;
    if (isDirectory) {
      DirectoryInfo info = new DirectoryInfo(target);
      DirectorySecurity security = info.GetAccessControl();
      FileSystemAccessRule rule = new FileSystemAccessRule(
        sid, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, type);
      security.RemoveAccessRuleAll(rule);
      security.AddAccessRule(rule);
      info.SetAccessControl(security);
    } else {
      FileInfo info = new FileInfo(target);
      FileSecurity security = info.GetAccessControl();
      FileSystemAccessRule rule = new FileSystemAccessRule(
        sid, rights, InheritanceFlags.None, PropagationFlags.None, type);
      security.RemoveAccessRuleAll(rule);
      security.AddAccessRule(rule);
      info.SetAccessControl(security);
    }
  }

  static SecurityIdentifier SidFromText(string capabilitySid) {
    IntPtr cap;
    if (!ConvertStringSidToSid(capabilitySid, out cap)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "ConvertStringSidToSid");
    }
    return new SecurityIdentifier(cap);
  }

  static IntPtr EnvBlock(string envText) {
    string normalized = envText == null ? "" : envText.Replace("\r\n", "\n").Replace("\n", "\0");
    if (!normalized.EndsWith("\0")) normalized = normalized + "\0";
    normalized = normalized + "\0";
    byte[] bytes = Encoding.Unicode.GetBytes(normalized);
    IntPtr mem = Marshal.AllocHGlobal(bytes.Length);
    Marshal.Copy(bytes, 0, mem, bytes.Length);
    return mem;
  }

  // Grants Modify on the EMPTY attempt folder and its temp folder only. Nothing is created inside the
  // worktree: the .git pointer file and node_modules are marked afterwards (see Protect).
  // Sets the mandatory integrity label (SACL only) on one existing object.
  // low=true labels it Low (sandbox may write, Medium cannot be written by it); low=false labels it Medium.
  // inherit=true applies OI|CI so objects created later under a directory take the same label.
  static void SetLabel(string path, bool low, bool inherit) {
    string flags = inherit ? "OICI" : "";
    string sddl = "S:(ML;" + flags + ";NW;;;" + (low ? "LW" : "ME") + ")";
    IntPtr descriptor;
    uint size;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, out descriptor, out size)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "label sddl");
    }
    try {
      bool present;
      bool defaulted;
      IntPtr sacl;
      if (!GetSecurityDescriptorSacl(descriptor, out present, out sacl, out defaulted) || !present) {
        throw new Exception("label descriptor has no SACL");
      }
      uint code = SetNamedSecurityInfoW(LongPath(path), SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl);
      if (code != 0) throw new System.ComponentModel.Win32Exception((int)code, "SetNamedSecurityInfo label " + path);
    } finally {
      LocalFree(descriptor);
    }
  }

  // Reads one security section (DACL or LABEL) of an existing object as SDDL text.
  static string ReadSecurityText(string path, uint section) {
    IntPtr owner, group, dacl, sacl, descriptor;
    uint code = GetNamedSecurityInfoW(LongPath(path), SE_FILE_OBJECT, section, out owner, out group, out dacl, out sacl, out descriptor);
    if (code != 0) throw new System.ComponentModel.Win32Exception((int)code, "GetNamedSecurityInfo " + path);
    try {
      IntPtr text;
      uint length;
      if (!ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor, SDDL_REVISION_1, section, out text, out length)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "ConvertSecurityDescriptorToString");
      }
      try {
        return Marshal.PtrToStringUni(text);
      } finally {
        LocalFree(text);
      }
    } finally {
      LocalFree(descriptor);
    }
  }

  // Explicit Deny for the CURRENT user SID. The sandboxed token keeps the user SID in its normal access check and
  // WRITE_RESTRICTED does not cover DELETE, and a Low worktree root does not stop delete of its direct children
  // (measured: a Medium .git inside a Low worktree was deleted). The deny blocks delete for the sandbox and the app
  // alike; the app removes it again with release() before it disposes the attempt folder.
  static SecurityIdentifier CurrentUser() {
    return WindowsIdentity.GetCurrent().User;
  }

  static void RemoveUserDenies(string target, bool isDirectory, SecurityIdentifier user) {
    FileSystemSecurity security = isDirectory
      ? (FileSystemSecurity)new DirectoryInfo(target).GetAccessControl()
      : (FileSystemSecurity)new FileInfo(target).GetAccessControl();
    List<FileSystemAccessRule> stale = new List<FileSystemAccessRule>();
    foreach (AuthorizationRule baseRule in security.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
      FileSystemAccessRule rule = baseRule as FileSystemAccessRule;
      if (rule != null && rule.AccessControlType == AccessControlType.Deny && rule.IdentityReference.Value == user.Value) {
        stale.Add(rule);
      }
    }
    if (stale.Count == 0) return;
    foreach (FileSystemAccessRule rule in stale) security.RemoveAccessRuleSpecific(rule);
    // One raw DACL write. The managed SetAccessControl also writes the owner and group, and on a 45k-file tree that was
    // measured at 56 s per release, against one DACL write of about 5 s (the same write ProtectDirectory makes).
    WriteDaclOnly(target, security);
  }

  // Writes only the DACL of one object, with SetNamedSecurityInfoW, so Windows walks the tree once.
  static void WriteDaclOnly(string path, FileSystemSecurity security) {
    byte[] descriptor = security.GetSecurityDescriptorBinaryForm();
    GCHandle pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
    try {
      bool daclPresent;
      bool daclDefaulted;
      IntPtr dacl;
      if (!GetSecurityDescriptorDacl(pinned.AddrOfPinnedObject(), out daclPresent, out dacl, out daclDefaulted) || !daclPresent) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "release dacl " + path);
      }
      uint code = SetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, dacl, IntPtr.Zero);
      if (code != 0) throw new System.ComponentModel.Win32Exception((int)code, "SetNamedSecurityInfo release " + path);
    } finally {
      pinned.Free();
    }
  }

  static void DenyCurrentUser(string target, bool isDirectory, FileSystemRights rights, InheritanceFlags inherit) {
    SecurityIdentifier user = CurrentUser();
    RemoveUserDenies(target, isDirectory, user);
    FileSystemAccessRule rule = new FileSystemAccessRule(user, rights, inherit, PropagationFlags.None, AccessControlType.Deny);
    if (isDirectory) {
      DirectoryInfo info = new DirectoryInfo(target);
      DirectorySecurity security = info.GetAccessControl();
      security.AddAccessRule(rule);
      info.SetAccessControl(security);
    } else {
      FileInfo info = new FileInfo(target);
      FileSecurity security = info.GetAccessControl();
      security.AddAccessRule(rule);
      info.SetAccessControl(security);
    }
  }

  // The attempts root refuses writes and deletes to the guard's SID, and folders made in it inherit that. An attempt's
  // own "allow" for its own SID stands nearer and wins, so a program in the low guard writes its own attempt only.
  // Written without a walk: attempts already there keep the security they were sealed with.
  static void MarkRoot(string root) {
    if (!File.Exists(LongPath(Path.Combine(root, ".ef-harness-attempt-root")))) return;
    SecurityIdentifier guard = new SecurityIdentifier(GUARD_SID);
    DirectorySecurity security = new DirectoryInfo(LongPath(root)).GetAccessControl(AccessControlSections.Access);
    foreach (AuthorizationRule rule in security.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
      if (rule.IdentityReference.Value == GUARD_SID) return;
    }
    security.AddAccessRule(new FileSystemAccessRule(
      guard,
      DENY_WRITE_RIGHTS,
      InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
      PropagationFlags.None,
      AccessControlType.Deny));
    // With both flags Windows keeps the folder "inheriting automatically". Without them it copies the rules into new
    // folders as if they had been set there, and the mark would stand before the attempt's own "allow".
    RawSecurityDescriptor raw = new RawSecurityDescriptor(security.GetSecurityDescriptorBinaryForm(), 0);
    raw.SetFlags(raw.ControlFlags | ControlFlags.DiscretionaryAclAutoInheritRequired | ControlFlags.DiscretionaryAclAutoInherited);
    byte[] descriptor = new byte[raw.BinaryLength];
    raw.GetBinaryForm(descriptor, 0);
    if (!SetFileSecurityW(LongPath(root), DACL_SECURITY_INFORMATION, descriptor)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "mark attempts root " + root);
    }
  }

  // Programs at a lower integrity level may not read, write or "execute" the process any more. Without this a guarded
  // program could end it: Windows counts ending a process as "execute", which a label leaves open by default.
  static bool ShieldProcess(int pid, string integritySid) {
    IntPtr process = OpenProcess(WRITE_OWNER, false, pid);
    if (process == IntPtr.Zero) return false;
    IntPtr descriptor = IntPtr.Zero;
    try {
      uint size;
      return ConvertStringSecurityDescriptorToSecurityDescriptorW("S:(ML;;NWNRNX;;;" + integritySid + ")", SDDL_REVISION_1, out descriptor, out size)
        && SetKernelObjectSecurity(process, LABEL_SECURITY_INFORMATION, descriptor);
    } finally {
      if (descriptor != IntPtr.Zero) LocalFree(descriptor);
      CloseHandle(process);
    }
  }

  static int ParentOf(int pid) {
    IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (process == IntPtr.Zero) return 0;
    try {
      IntPtr[] basic = new IntPtr[6];
      int got;
      return NtQueryInformationProcess(process, 0, basic, IntPtr.Size * 6, out got) == 0 ? basic[5].ToInt32() : 0;
    } finally {
      CloseHandle(process);
    }
  }

  // Shields this process, the one that started it (EF's backend), and EF's own programs above that. Returns their ids.
  // Best effort: a process that cannot be shielded is left as it was. Other programs of the user are never touched.
  public static string ShieldOwnProcesses() {
    List<string> done = new List<string>();
    IntPtr token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL, out token)) return "";
    string level;
    try {
      IntPtr label = TokenInformation(token, TokenIntegrityLevel);
      level = new SecurityIdentifier(Marshal.ReadIntPtr(label)).Value;
      Marshal.FreeHGlobal(label);
    } finally {
      CloseHandle(token);
    }
    int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
    for (int depth = 0; depth < 6 && pid > 4; depth++) {
      if (depth > 1) {
        string name;
        try { name = System.Diagnostics.Process.GetProcessById(pid).ProcessName; } catch (Exception) { break; }
        if (name != "ef-cli" && !name.StartsWith("EF Harness")) break;
      }
      if (ShieldProcess(pid, level)) done.Add(pid.ToString());
      pid = ParentOf(pid);
    }
    return string.Join(",", done.ToArray());
  }

  // Grants Modify on the EMPTY attempt folder and its temp folder, and labels both Low so the Low sandbox can
  // write them. Refuses a non-empty worktree BEFORE any ACL or label change, so a foreign folder is never touched.
  // The worktree root also denies DELETE_CHILD to the user SID, so no direct child (.git) can be deleted via the root.
  public static string Prepare(string worktree, string tempDir, string capabilitySid, bool requireEmpty) {
    if (requireEmpty && Directory.Exists(LongPath(worktree)) && Directory.GetFileSystemEntries(LongPath(worktree)).Length > 0) {
      return Error("prepare refuses a non-empty worktree: " + worktree);
    }
    SecurityIdentifier sid = SidFromText(capabilitySid);
    MarkRoot(Path.GetDirectoryName(worktree));
    Grant(worktree, sid);
    Grant(tempDir, sid);
    SetLabel(worktree, true, true);
    SetLabel(tempDir, true, true);
    DenyCurrentUser(LongPath(worktree), true, FileSystemRights.DeleteSubdirectoriesAndFiles, InheritanceFlags.None);
    return "{\"ok\":true,\"capabilitySid\":\"" + Esc(capabilitySid) + "\"}";
  }

  // Protects one existing file or directory (the .git pointer file, or node_modules): deny-write for the
  // capability SID, a Medium label (NO_WRITE_UP), and a user-SID deny on DELETE (the object itself).
  public static string Protect(string path, string capabilitySid, bool isDirectory) {
    SecurityIdentifier sid = SidFromText(capabilitySid);
    if (!(isDirectory ? Directory.Exists(LongPath(path)) : File.Exists(LongPath(path)))) {
      return Error("protect target is missing: " + path);
    }
    if (IsReparsePoint(path)) return Error("protect refuses a reparse point: " + path);
    if (isDirectory) {
      ProtectDirectory(path, sid);
      return "{\"ok\":true}";
    }
    SetRule(path, sid, false, true);
    SetLabel(path, false, false);
    DenyCurrentUser(LongPath(path), false, FileSystemRights.Delete, InheritanceFlags.None);
    return "{\"ok\":true}";
  }

  // Labels a pool node_modules tree Medium (NO_WRITE_UP) with ONE label write. It runs in the background at refill, so no
  // checkout waits for it. No DACL is written: a user-SID deny on the tree root would stop the daemon renaming the tree
  // into a worktree, because a rename needs DELETE on the source directory. The label survives that rename.
  public static string ProtectPool(string path) {
    if (!Directory.Exists(LongPath(path))) return Error("protect-pool target is missing: " + path);
    if (IsReparsePoint(path)) return Error("protect-pool refuses a reparse point: " + path);
    SetLabel(path, false, true);
    return "{\"ok\":true}";
  }

  // Protects a directory with ONE security write. Windows walks every child on each DACL or label write (about 5 s per
  // write for 45k files), so the deny, the user-SID DELETE deny and the Medium label are written together, as one
  // SetNamedSecurityInfoW call. The rules and the label are the same as before: only the number of walks changes.
  static void ProtectDirectory(string path, SecurityIdentifier sid) {
    SecurityIdentifier user = CurrentUser();
    DirectoryInfo info = new DirectoryInfo(LongPath(path));
    DirectorySecurity security = info.GetAccessControl();
    List<FileSystemAccessRule> stale = new List<FileSystemAccessRule>();
    foreach (AuthorizationRule baseRule in security.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
      FileSystemAccessRule rule = baseRule as FileSystemAccessRule;
      if (rule != null && rule.AccessControlType == AccessControlType.Deny && rule.IdentityReference.Value == user.Value) {
        stale.Add(rule);
      }
    }
    foreach (FileSystemAccessRule rule in stale) security.RemoveAccessRuleSpecific(rule);
    FileSystemAccessRule denyWrite = new FileSystemAccessRule(
      sid, DENY_WRITE_RIGHTS, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Deny);
    security.RemoveAccessRuleAll(denyWrite);
    security.AddAccessRule(denyWrite);
    security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.Delete, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Deny));
    byte[] descriptor = security.GetSecurityDescriptorBinaryForm();
    GCHandle pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
    IntPtr labelDescriptor = IntPtr.Zero;
    try {
      bool daclPresent;
      bool daclDefaulted;
      IntPtr dacl;
      if (!GetSecurityDescriptorDacl(pinned.AddrOfPinnedObject(), out daclPresent, out dacl, out daclDefaulted) || !daclPresent) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "protect dacl " + path);
      }
      uint size;
      if (!ConvertStringSecurityDescriptorToSecurityDescriptorW("S:(ML;OICI;NW;;;ME)", SDDL_REVISION_1, out labelDescriptor, out size)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "protect label sddl");
      }
      bool saclPresent;
      bool saclDefaulted;
      IntPtr sacl;
      if (!GetSecurityDescriptorSacl(labelDescriptor, out saclPresent, out sacl, out saclDefaulted) || !saclPresent) {
        throw new Exception("protect label descriptor has no SACL");
      }
      uint code = SetNamedSecurityInfoW(LongPath(path), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, dacl, sacl);
      if (code != 0) throw new System.ComponentModel.Win32Exception((int)code, "SetNamedSecurityInfo protect " + path);
    } finally {
      pinned.Free();
      if (labelDescriptor != IntPtr.Zero) LocalFree(labelDescriptor);
    }
  }

  // Removes the user-SID deny rules from one object so the app can delete it when the attempt folder is disposed.
  public static string Release(string path, bool isDirectory) {
    string target = LongPath(path);
    bool exists = isDirectory ? Directory.Exists(target) : File.Exists(target);
    if (!exists) return "{\"ok\":true,\"exists\":false}";
    // Fail closed: a link swapped in for an attempt object must never have its target re-permissioned.
    if (IsReparsePoint(path)) return Error("release refuses a reparse point: " + path);
    RemoveUserDenies(target, isDirectory, CurrentUser());
    return "{\"ok\":true,\"exists\":true}";
  }

  // Reads back one object: the capability SID's explicit Allow Modify / Deny write, the mandatory label SDDL,
  // whether it is a reparse point, and the DACL SDDL (the TypeScript side fingerprints acl + label).
  public static string Verify(string path, string capabilitySid, bool isDirectory) {
    string sidText = SidFromText(capabilitySid).Value;
    string target = LongPath(path);
    bool exists = isDirectory ? Directory.Exists(target) : File.Exists(target);
    if (!exists) return "{\"ok\":true,\"exists\":false,\"reparse\":false,\"allowModify\":false,\"denyWrite\":false,\"userDeny\":false,\"userDenyDelete\":false,\"userDenyDeleteChild\":false,\"label\":\"\",\"acl\":\"\"}";
    bool reparse = IsReparsePoint(path);
    FileSystemSecurity security = isDirectory
      ? (FileSystemSecurity)new DirectoryInfo(target).GetAccessControl()
      : (FileSystemSecurity)new FileInfo(target).GetAccessControl();
    bool allow = false;
    bool deny = false;
    bool userDenyDelete = false;
    bool userDenyDeleteChild = false;
    string userText = CurrentUser().Value;
    foreach (AuthorizationRule baseRule in security.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
      FileSystemAccessRule denyRule = baseRule as FileSystemAccessRule;
      if (denyRule != null && denyRule.AccessControlType == AccessControlType.Deny && denyRule.IdentityReference.Value == userText) {
        if ((denyRule.FileSystemRights & FileSystemRights.Delete) == FileSystemRights.Delete) userDenyDelete = true;
        if ((denyRule.FileSystemRights & FileSystemRights.DeleteSubdirectoriesAndFiles) == FileSystemRights.DeleteSubdirectoriesAndFiles) userDenyDeleteChild = true;
      }
      FileSystemAccessRule rule = baseRule as FileSystemAccessRule;
      if (rule == null || rule.IdentityReference.Value != sidText) continue;
      if (rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & ALLOW_RIGHTS) == ALLOW_RIGHTS) allow = true;
      if (rule.AccessControlType == AccessControlType.Deny && (rule.FileSystemRights & FileSystemRights.Write) == FileSystemRights.Write) deny = true;
    }
    bool userDeny = userDenyDelete || userDenyDeleteChild;
    string label = ReadSecurityText(path, LABEL_SECURITY_INFORMATION);
    string acl = ReadSecurityText(path, DACL_SECURITY_INFORMATION);
    return "{\"ok\":true,\"exists\":true,\"reparse\":" + (reparse ? "true" : "false")
      + ",\"allowModify\":" + (allow ? "true" : "false")
      + ",\"denyWrite\":" + (deny ? "true" : "false")
      + ",\"userDeny\":" + (userDeny ? "true" : "false")
      + ",\"userDenyDelete\":" + (userDenyDelete ? "true" : "false")
      + ",\"userDenyDeleteChild\":" + (userDenyDeleteChild ? "true" : "false")
      + ",\"label\":\"" + Esc(label) + "\",\"acl\":\"" + Esc(acl) + "\"}";
  }

  // Walks an EXISTING tree (explicit opt-in only). Reparse points (junctions, symlinks) are never followed and
  // never re-permissioned, so a link cannot pull ACL changes onto files outside the attempt folder.
  public static string Tree(string root, string capabilitySid, string mode) {
    SecurityIdentifier sid = SidFromText(capabilitySid);
    bool deny = mode == "deny";
    if (!Directory.Exists(LongPath(root))) return Error("tree root is missing: " + root);
    if (IsReparsePoint(root)) return Error("tree root is a reparse point: " + root);
    int applied = 0;
    int skipped = 0;
    SetRule(root, sid, true, deny);
    SetLabel(root, !deny, true);
    applied = applied + 1;
    Stack<string> pending = new Stack<string>();
    pending.Push(root);
    while (pending.Count > 0) {
      string dir = pending.Pop();
      foreach (string entry in Directory.GetFileSystemEntries(LongPath(dir))) {
        if (IsReparsePoint(entry)) {
          skipped = skipped + 1;
          continue;
        }
        bool isDirectory = Directory.Exists(LongPath(entry));
        SetRule(entry, sid, isDirectory, deny);
        SetLabel(entry, !deny, isDirectory);
        applied = applied + 1;
        if (isDirectory) pending.Push(entry);
      }
    }
    return "{\"ok\":true,\"applied\":" + applied + ",\"skippedReparse\":" + skipped + "}";
  }

  public static string Classify(string target) {
    if (target.StartsWith("\\\\")) return "{\"ok\":true,\"drive\":\"unc\"}";
    string root = Path.GetPathRoot(target);
    if (root == null || root.Length == 0) return "{\"ok\":true,\"drive\":\"unknown\"}";
    uint kind = GetDriveType(root);
    string name = "unknown";
    if (kind == 2) name = "removable";
    else if (kind == 3) name = "fixed";
    else if (kind == 4) name = "remote";
    else if (kind == 5) name = "cdrom";
    else if (kind == 6) name = "ramdisk";
    return "{\"ok\":true,\"drive\":\"" + name + "\"}";
  }

  // Node writes the control file through a temp file and a rename, but a reader can still meet a handle the writer
  // holds. Read with shared access; a transient IO failure or empty text means "not written yet", so keep polling.
  // Waits for the process while polling the control file every 100 ms. Returns WAIT_TIMEOUT when the time runs out. A
  // "terminate" directive ends the process and returns its termination status.
  static uint WaitPollingControl(IntPtr process, string controlFile, int timeoutMs) {
    string target = LongPath(controlFile);
    int elapsed = 0;
    while (elapsed < timeoutMs) {
      int slice = Math.Min(100, timeoutMs - elapsed);
      uint status = WaitForSingleObject(process, (uint)slice);
      if (status != WAIT_TIMEOUT) return status;
      elapsed = elapsed + slice;
      if (File.Exists(target) && ReadControl(target) == "terminate") {
        TerminateProcess(process, 1);
        return WaitForSingleObject(process, 5000);
      }
    }
    return WAIT_TIMEOUT;
  }

  static string ReadControl(string path) {
    try {
      using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
        using (StreamReader reader = new StreamReader(stream)) {
          string text = reader.ReadToEnd().Trim();
          return text.Length == 0 ? null : text;
        }
      }
    } catch (IOException) {
      return null;
    } catch (UnauthorizedAccessException) {
      return null;
    }
  }

  static void SetLowIntegrity(IntPtr token) {
    IntPtr lowSid;
    if (!ConvertStringSidToSid(LOW_INTEGRITY_SID, out lowSid)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "ConvertStringSidToSid low integrity");
    }
    SID_AND_ATTRIBUTES label = new SID_AND_ATTRIBUTES();
    label.Sid = lowSid;
    label.Attributes = SE_GROUP_INTEGRITY;
    int size = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
    IntPtr mem = Marshal.AllocHGlobal(size);
    try {
      Marshal.StructureToPtr(label, mem, false);
      if (!SetTokenInformationRaw(token, TokenIntegrityLevel, mem, size)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "SetTokenInformation TokenIntegrityLevel");
      }
    } finally {
      Marshal.FreeHGlobal(mem);
    }
  }

  public static string Launch(
    string capabilitySid,
    bool suspend,
    string pidFile,
    string controlFile,
    string executable,
    string commandLine,
    string cwd,
    string envText,
    int timeoutMs,
    bool lowGuard) {
    IntPtr cap;
    if (!ConvertStringSidToSid(capabilitySid, out cap)) return Error("ConvertStringSidToSid failed: " + Marshal.GetLastWin32Error());
    IntPtr processToken;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL, out processToken)) {
      return Error("OpenProcessToken failed: " + Marshal.GetLastWin32Error());
    }
    IntPtr logon = LogonSid(processToken);
    IntPtr everyone = EveryoneSid();
    SID_AND_ATTRIBUTES[] restrict = new SID_AND_ATTRIBUTES[3];
    restrict[0].Sid = cap;
    restrict[0].Attributes = 0;
    restrict[1].Sid = logon;
    restrict[1].Attributes = 0;
    restrict[2].Sid = everyone;
    restrict[2].Attributes = 0;
    IntPtr restricted;
    // The low guard is the same launch without the write-restricted check, under which a process cannot start a child
    // with piped output. Low integrity still refuses writes and deletes on everything labelled Medium or unlabelled.
    // Its second check keeps it out of other attempts (LowGuardSids, MarkRoot).
    // One gap against the strict guard: AppData\LocalLow stays writable, because Windows labels that folder Low.
    uint flags = DISABLE_MAX_PRIVILEGE | LUA_TOKEN;
    if (!lowGuard) flags |= WRITE_RESTRICTED;
    if (lowGuard) restrict = LowGuardSids(processToken, cap);
    if (!CreateRestrictedToken(processToken, flags, 0, IntPtr.Zero, 0, IntPtr.Zero, (uint)restrict.Length, restrict, out restricted)) {
      return Error("CreateRestrictedToken failed: " + Marshal.GetLastWin32Error());
    }
    // WRITE_RESTRICTED does not cover DELETE. Low integrity does: NO_WRITE_UP blocks write and delete on Medium objects.
    SetLowIntegrity(restricted);
    SetDefaultDacl(restricted, logon, cap);
    IntPtr env = EnvBlock(envText);
    STARTUPINFO si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    si.lpDesktop = "WinSta0\\Default";
    PROCESS_INFORMATION pi;
    uint createFlags = CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW;
    // Every launch starts suspended, so the broker can place it in its kill-on-close job before any code runs.
    createFlags = createFlags | CREATE_SUSPENDED;
    bool created;
    int createError;
    try {
      created = CreateProcessAsUser(restricted, executable, commandLine, IntPtr.Zero, IntPtr.Zero, false, createFlags, env, cwd, ref si, out pi);
      createError = Marshal.GetLastWin32Error();
    } finally {
      Marshal.FreeHGlobal(env);
    }
    if (!created) {
      CloseHandle(processToken);
      CloseHandle(restricted);
      return Error("CreateProcessAsUser failed: " + createError);
    }
    IntPtr job = CreateKillOnCloseJob();
    if (job == IntPtr.Zero || !AssignProcessToJobObject(job, pi.hProcess)) {
      int jobError = Marshal.GetLastWin32Error();
      TerminateProcess(pi.hProcess, 1);
      CloseHandle(pi.hThread);
      CloseHandle(pi.hProcess);
      if (job != IntPtr.Zero) CloseHandle(job);
      CloseHandle(processToken);
      CloseHandle(restricted);
      return Error("job object failed: " + jobError);
    }
    try {
    if (suspend) {
      try {
        // Written through a temp file and a rename, so a reader never sees a partial pid. A stale pid file from an
        // earlier launch is deleted first, because File.Move does not overwrite on .NET Framework.
        string pidTarget = LongPath(pidFile);
        string pidTmp = LongPath(pidFile + ".tmp");
        string controlTarget = LongPath(controlFile);
        File.WriteAllText(pidTmp, pi.dwProcessId.ToString());
        if (File.Exists(pidTarget)) File.Delete(pidTarget);
        File.Move(pidTmp, pidTarget);
        int waited = 0;
        bool resumed = false;
        while (waited < 30000) {
          string directive = File.Exists(controlTarget) ? ReadControl(controlTarget) : null;
          if (directive != null) {
            if (directive == "resume") {
              ResumeThread(pi.hThread);
              resumed = true;
            } else {
              TerminateProcess(pi.hProcess, 1);
              CloseHandle(pi.hThread);
              CloseHandle(pi.hProcess);
              CloseHandle(processToken);
              CloseHandle(restricted);
              return "{\"ok\":false,\"error\":\"terminated before resume\",\"pid\":" + pi.dwProcessId + "}";
            }
            break;
          }
          Sleep(50);
          waited = waited + 50;
        }
        if (!resumed) {
          TerminateProcess(pi.hProcess, 1);
          CloseHandle(pi.hThread);
          CloseHandle(pi.hProcess);
          CloseHandle(processToken);
          CloseHandle(restricted);
          return "{\"ok\":false,\"error\":\"suspend timeout\",\"pid\":" + pi.dwProcessId + "}";
        }
      } catch (Exception ex) {
        TerminateProcess(pi.hProcess, 1);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        CloseHandle(processToken);
        CloseHandle(restricted);
        return Error("suspend failed: " + ex.Message);
      }
    }
    if (!suspend) ResumeThread(pi.hThread);
    // A non-suspended launch has no pause point, so the broker polls the control file while it waits. A "terminate"
    // directive (written when the caller aborts) ends the wrapper process.
    uint wait = suspend
      ? WaitForSingleObject(pi.hProcess, (uint)timeoutMs)
      : WaitPollingControl(pi.hProcess, controlFile, timeoutMs);
    bool timedOut = wait == WAIT_TIMEOUT;
    if (timedOut) TerminateProcess(pi.hProcess, 1);
    uint code;
    GetExitCodeProcess(pi.hProcess, out code);
    int pid = pi.dwProcessId;
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    CloseHandle(processToken);
    CloseHandle(restricted);
    return "{\"ok\":true,\"exitCode\":" + code + ",\"pid\":" + pid + ",\"timedOut\":" + (timedOut ? "true" : "false") + "}";
    } finally {
      CloseHandle(job);
    }
  }
}
"@

  function Invoke-BrokerRequest($req) {
    $action = [string]$req.action
    if ($action -eq "prepare") {
      $requireEmpty = $true
      if ($req.requireEmpty -eq $false) { $requireEmpty = $false }
      return [TierCBroker]::Prepare([string]$req.worktree, [string]$req.temp, [string]$req.capabilitySid, $requireEmpty)
    }
    if ($action -eq "classify") {
      return [TierCBroker]::Classify([string]$req.path)
    }
    if ($action -eq "protect") {
      return [TierCBroker]::Protect([string]$req.path, [string]$req.capabilitySid, [bool]$req.isDirectory)
    }
    if ($action -eq "protect-pool") {
      return [TierCBroker]::ProtectPool([string]$req.path)
    }
    if ($action -eq "release") {
      $parts = @()
      foreach ($item in @($req.items)) {
        $parts += [TierCBroker]::Release([string]$item.path, [bool]$item.isDirectory)
      }
      return ('{"ok":true,"results":[' + ($parts -join ",") + ']}')
    }
    if ($action -eq "verify") {
      return [TierCBroker]::Verify([string]$req.path, [string]$req.capabilitySid, [bool]$req.isDirectory)
    }
    if ($action -eq "verify-many") {
      $parts = @()
      foreach ($item in @($req.items)) {
        $parts += [TierCBroker]::Verify([string]$item.path, [string]$item.capabilitySid, [bool]$item.isDirectory)
      }
      return ('{"ok":true,"results":[' + ($parts -join ",") + ']}')
    }
    if ($action -eq "tree") {
      return [TierCBroker]::Tree([string]$req.root, [string]$req.capabilitySid, [string]$req.mode)
    }
    if ($action -eq "launch") {
      $envText = ""
      if ($req.envB64) {
        $envText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$req.envB64))
      }
      $suspend = $false
      if ($req.suspend -eq $true) { $suspend = $true }
      $timeout = 60000
      if ($req.timeoutMs) { $timeout = [int]$req.timeoutMs }
      return [TierCBroker]::Launch(
        [string]$req.capabilitySid,
        $suspend,
        [string]$req.pidFile,
        [string]$req.controlFile,
        [string]$req.executable,
        [string]$req.commandLine,
        [string]$req.cwd,
        $envText,
        $timeout,
        ([string]$req.guard -eq "low"))
    }
    $script:unknownAction = $true
    return '{"ok":false,"error":"unknown action"}'
  }

  # Warm mode: this process compiled the broker once above. It answers one JSON request per stdin line, with one
  # `{"id":N,"result":...}` line per request, until stdin closes. Stdout carries only these lines after `ready`.
  function Serve-BrokerLoop {
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
    $writer = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
    $writer.AutoFlush = $true
    $shielded = ""
    try { $shielded = [TierCBroker]::ShieldOwnProcesses() } catch { }
    $writer.WriteLine('{"ready":true,"shielded":[' + $shielded + ']}')
    while ($true) {
      $line = $reader.ReadLine()
      if ($line -eq $null) { break }
      if ($line.Trim().Length -eq 0) { continue }
      $id = "null"
      try {
        $req = $line | ConvertFrom-Json
        if ($req.id -ne $null) { $id = [string]$req.id }
        $result = Invoke-BrokerRequest $req
      } catch {
        $message = $_.Exception.Message
        if (-not $message) { $message = "tier c broker failed" }
        $escaped = $message.Replace('\', '\\').Replace('"', '\"').Replace("`r", '').Replace("`n", ' ')
        $result = '{"ok":false,"error":"' + $escaped + '"}'
      }
      $writer.WriteLine('{"id":' + $id + ',"result":' + $result + '}')
    }
  }

  if ($Serve) {
    Serve-BrokerLoop
    exit 0
  }

  # Node writes the request as UTF-8 (no BOM). Windows PowerShell 5.1 reads ANSI unless told, which mangles non-ASCII paths.
  $req = Get-Content -Raw -Encoding UTF8 -Path $RequestPath | ConvertFrom-Json
  $json = Invoke-BrokerRequest $req
  Write-Result $json
  if ($script:unknownAction) { exit 1 }
  exit 0
}
catch {
  $message = $_.Exception.Message
  if (-not $message) { $message = "tier c broker failed" }
  $escaped = $message.Replace('\', '\\').Replace('"', '\"').Replace("`r", '').Replace("`n", ' ')
  if ($Serve) {
    [Console]::Out.WriteLine('{"fatal":"' + $escaped + '"}')
  } else {
    Write-Result ('{"ok":false,"error":"' + $escaped + '"}')
  }
  exit 1
}
