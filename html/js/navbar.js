// navbar.js
document.addEventListener("DOMContentLoaded", function () {
  const navbarHTML = `
      <nav class="bottom-nav" style="z-index: 1000; position: fixed; bottom: 0; left: 50%; transform: translateX(-50%); width: 100%; max-width: 100%;">
        <button class="nav-btn active" onclick="window.location.href='user-home.html'">
            <img src="../assets/icons/home.svg" class="w-6 h-6" />
            <span class="text-[10px]">Home</span>
        </button>
        <button class="nav-btn" onclick="window.location.href='team.html'">
           <img src="../assets/icons/user.svg" class="w-6 h-6" />
            <span class="text-[10px]">Teams</span>
        </button>
        <button class="nav-btn" onclick="window.location.href='affiliate.html'">
            <img src="../assets/icons/acadamic.svg" class="w-6 h-6" />
            <span class="text-[10px]">Dashboard</span>
        </button>
        <button class="nav-btn" onclick="window.location.href='wallet.html'">
            <img src="../assets/icons/card.svg" class="w-6 h-6" />
            <span class="text-[10px]">Wallet</span>
        </button>
        <button class="nav-btn" onclick="window.location.href='profile.html'">
            <img src="../assets/icons/user.svg" class="w-6 h-6" />
            <span class="text-[10px]">Profile</span>
        </button>
      </nav>`;

  // body sas a navigation inject korba
  document.body.insertAdjacentHTML("beforeend", navbarHTML);

  // bortoman paige onujai active class select kora
  const currentPage = window.location.pathname.split("/").pop();
  const navButtons = document.querySelectorAll(".nav-btn");

  navButtons.forEach((btn) => {
    btn.classList.remove("active");
    const onclickAttr = btn.getAttribute("onclick");
    if (onclickAttr && onclickAttr.includes(currentPage)) {
      btn.classList.add("active");
    }
  });
});
