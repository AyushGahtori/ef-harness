export function Nav() {
  var brand = "VibeOrders";
  return (
    <nav data-brand={brand}>
      <a href="/dashboard">Dashboard</a>
      <a href="#">Team Invites</a>
    </nav>
  );
}
