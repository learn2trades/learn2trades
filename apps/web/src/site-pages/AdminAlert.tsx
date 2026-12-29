import { useEffect } from "react";
import Swal from "sweetalert2";

type AdminAlertProps = {
  error?: string;
  success?: string;
};

function messageFingerprint(message: string) {
  let hash = 2166136261;
  for (let index = 0; index < message.length; index += 1) {
    hash = Math.imul(hash ^ message.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function AdminAlert({ error, success }: AdminAlertProps) {
  const message = error || success;
  const icon = error ? "error" : "success";

  useEffect(() => {
    if (!message) return;

    let active = true;
    const refreshKey = `admin-alert-refresh:${window.location.pathname}:${icon}:${messageFingerprint(message)}`;

    void Swal.fire({
      title: error ? "Error" : "Success",
      text: message,
      icon,
      confirmButtonText: "Close",
      showCloseButton: true,
      buttonsStyling: false,
      customClass: {
        popup: "admin-swal-popup",
        title: "admin-swal-title",
        htmlContainer: "admin-swal-message",
        confirmButton: "admin-swal-confirm",
        closeButton: "admin-swal-close",
      },
    }).then(() => {
      if (!active) return;
      if (window.sessionStorage.getItem(refreshKey)) {
        window.sessionStorage.removeItem(refreshKey);
        return;
      }
      window.sessionStorage.setItem(refreshKey, "1");
      window.location.reload();
    });

    return () => {
      active = false;
      Swal.close();
    };
  }, [error, icon, message, success]);

  return null;
}
